import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import type { DdmObject } from '../protocol/ddm'
import { buildRdbcmm, buildRdbrllbck, expectSqlcard, parseEnduowrm } from '../protocol/commands'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'

/** RDBCMM as a chain entry, to send after a statement when autocommit is on. */
export function commitEntry(): ChainEntry {
  return { type: DssType.REQUEST, payload: buildRdbcmm() }
}

/** Check the replies to RDBCMM or RDBRLLBCK. Throws what the server reported. */
export function checkEndUnitOfWork(
  session: Session,
  replies: readonly DdmObject[],
  context: string,
): void {
  const options = { ...session.sql.reply, context }
  parseEnduowrm(replies, options)
  expectSqlcard(replies, options)
}

/** Commit the current unit of work. */
export async function commit(session: Session, options: RequestOptions = {}): Promise<void> {
  const [replies] = replyGroups(await session.request([commitEntry()], options))
  checkEndUnitOfWork(session, replies!, 'committing')
}

/** Roll back the current unit of work. */
export async function rollback(session: Session, options: RequestOptions = {}): Promise<void> {
  const entry = { type: DssType.REQUEST, payload: buildRdbrllbck() }
  const [replies] = replyGroups(await session.request([entry], options))
  checkEndUnitOfWork(session, replies!, 'rolling back')
}
