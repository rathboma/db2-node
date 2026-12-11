import { CP, readDdmObjects } from '../protocol/ddm'
import { DssType } from '../protocol/dss'
import type { ReplyCollector } from '../protocol/dss'

/**
 * Where the session stands in its unit of work, as far as the driver can
 * tell from the replies, plus the settings statements read when they are
 * sent.
 *
 * Db2 sends RDBUPDRM with the first statement that changes the database in
 * a unit of work, ENDUOWRM when the unit of work ends (RDBCMM, RDBRLLBCK,
 * or a COMMIT or ROLLBACK statement), and ABNUOWRM when the server rolls it
 * back itself (deadlock or lock timeout, SQLCODE -911). Reads open a unit of work
 * too but send neither, so `uncommittedUpdates` says whether there is work
 * a rollback would lose, not whether locks are held.
 */
export class TransactionState {
  private updated = false
  private ends = 0
  /**
   * Commit after every statement. On by default, as in the CLI and JDBC
   * drivers. Statements read it when they are called, so changing it
   * affects statements called afterwards, not ones already queued.
   */
  autocommit = true
  /**
   * RDBCMTOK: let SQL text COMMIT or ROLLBACK the unit of work. On by
   * default; the transaction helper turns it off so only it ends the unit
   * of work. When off, Db2 refuses such statements with CMMRQSRM
   * (SQLCODE -426 or -427).
   */
  sqlCommitAllowed = true

  /** True when the unit of work has changed the database and not yet ended. */
  get uncommittedUpdates(): boolean {
    return this.updated
  }

  /**
   * How many units of work the server has reported ended (ENDUOWRM or
   * ABNUOWRM) on this session. The transaction helper compares it to tell
   * whether its unit of work is still the one it started.
   */
  get endedUnitsOfWork(): number {
    return this.ends
  }

  /** Follow RDBUPDRM, ENDUOWRM and ABNUOWRM in a reply chain, in arrival order. */
  observe(collector: ReplyCollector): void {
    for (const dss of collector.all) {
      if (dss.type !== DssType.REPLY) continue
      for (const obj of readDdmObjects(dss.payload)) {
        if (obj.codePoint === CP.RDBUPDRM) this.updated = true
        else if (obj.codePoint === CP.ENDUOWRM || obj.codePoint === CP.ABNUOWRM) {
          this.updated = false
          this.ends++
        }
      }
    }
  }
}
