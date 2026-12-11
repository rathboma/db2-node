import type { DdmObject } from '../protocol/ddm'
import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import { buildPrpsqlstt } from '../protocol/commands'
import type { SectionTarget, SqlText } from '../protocol/commands'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'
import { readDescription } from './describe'

/**
 * Keeps a prepared statement prepared on servers that drop it when a unit
 * of work ends. Db2 for z/OS binds the NULLID packages KEEPDYNAMIC(NO), so
 * after a COMMIT or ROLLBACK (autocommit included) running the statement
 * fails with SQLCODE -514 or -518; IBM's drivers prepare it again, and so
 * does this. A held cursor left open keeps its statement, and preparing
 * that one again is harmless.
 */
export class Reprepare {
  /** session.transaction.endedUnitsOfWork when the statement was last prepared. */
  private preparedAt: number
  private sendingAt: number | undefined

  constructor(
    private readonly session: Session,
    private readonly target: SectionTarget,
    private readonly text: SqlText,
  ) {
    this.preparedAt = session.transaction.endedUnitsOfWork
  }

  /** PRPSQLSTT and SQLSTT to send first, when the statement may be gone; else none. */
  entries(): ChainEntry[] {
    const ended = this.session.transaction.endedUnitsOfWork
    if (this.session.sql.keepsPrepared || ended === this.preparedAt) return []
    this.sendingAt = ended
    const { command, data } = buildPrpsqlstt(this.target, this.text)
    return [
      { type: DssType.REQUEST, payload: command },
      ...data.map((payload) => ({ type: DssType.OBJECT, payload, sameCorrelator: true })),
    ]
  }

  /**
   * Check the PRPSQLSTT replies when entries() gave any: `groups` loses its
   * first group then. Throws what the server reported.
   */
  check(sent: boolean, groups: (readonly DdmObject[])[]): void {
    if (!sent) return
    const replies = groups.shift()!
    readDescription(this.session, replies, 'preparing SQL again')
    // A commit chained after the statement makes it stale again.
    this.preparedAt = this.sendingAt!
  }

  /** Prepare again in a round trip of its own, when needed. */
  async refresh(options: RequestOptions): Promise<void> {
    const entries = this.entries()
    if (entries.length === 0) return
    this.check(true, replyGroups(await this.session.request(entries, options)))
  }
}
