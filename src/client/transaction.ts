import { Db2Error, Db2SqlError } from '../errors'
import type { IsolationLevel, Session } from '../session'
import { commit, executeImmediate, rollback } from '../statement'
import type { ExecuteResult } from '../statement'
import type { ExecuteOptions } from './connection'

export interface TransactionOptions {
  /** Isolation for this transaction only; the connection's level is restored afterwards. */
  isolation?: IsolationLevel
}

/**
 * The handle `connection.transaction()` passes to its callback. Statements
 * run in the transaction's unit of work; the helper commits when the
 * callback resolves and rolls back when it throws. After that the handle
 * refuses further statements.
 */
export class Transaction {
  private ended = false
  private rolledBack: Db2SqlError | undefined

  /** @internal */
  constructor(
    private readonly session: Session,
    /** Isolation the transaction's statements run at. */
    readonly isolation: IsolationLevel,
  ) {}

  /** Run an SQL statement that returns no rows, in this transaction. */
  async execute(sql: string, options: ExecuteOptions = {}): Promise<ExecuteResult> {
    this.checkUsable()
    try {
      return await executeImmediate(this.session, sql, options)
    } catch (err) {
      // Class 40 (deadlock, lock timeout -911, ...): the server already
      // rolled back the whole unit of work, so later statements would run
      // in a new one and could be committed on their own.
      if (err instanceof Db2SqlError && err.sqlstate.startsWith('40')) this.rolledBack ??= err
      throw err
    }
  }

  /** @internal Throws if the transaction can no longer run statements or commit. */
  checkUsable(): void {
    if (this.ended) throw new Db2Error('the transaction has already ended')
    if (this.rolledBack) {
      throw new Db2Error('the server rolled back the transaction after an earlier error', {
        cause: this.rolledBack,
      })
    }
  }

  /** @internal */
  end(): void {
    this.ended = true
  }
}

/**
 * Run `fn` in a transaction on `session`: autocommit off, COMMIT and
 * ROLLBACK statements refused (RDBCMTOK off), commit if `fn` resolves,
 * roll back if it throws. The session's autocommit and isolation are put
 * back afterwards.
 */
export async function runTransaction<T>(
  session: Session,
  fn: (tx: Transaction) => Promise<T> | T,
  options: TransactionOptions,
): Promise<T> {
  if (session.transaction.uncommittedUpdates) {
    throw new Db2Error(
      'the connection has uncommitted changes: commit or roll back before starting a transaction',
    )
  }
  const saved = { autocommit: session.autocommit, isolation: session.isolation }
  const isolation = options.isolation ?? saved.isolation
  session.isolation = isolation
  session.autocommit = false
  session.transaction.sqlCommitAllowed = false
  const tx = new Transaction(session, isolation)
  try {
    let result: T
    try {
      result = await fn(tx)
      tx.checkUsable()
    } catch (err) {
      tx.end()
      await rollbackQuietly(session)
      throw err
    }
    tx.end()
    try {
      await commit(session)
    } catch (err) {
      // Db2 rolls back a unit of work it cannot commit; make sure of it.
      await rollbackQuietly(session)
      throw err
    }
    return result
  } finally {
    session.transaction.sqlCommitAllowed = true
    session.autocommit = saved.autocommit
    session.isolation = saved.isolation
  }
}

/** Roll back unless the session is gone; the error that got us here matters more. */
async function rollbackQuietly(session: Session): Promise<void> {
  if (session.state === 'closed' || session.state === 'failed') return
  await rollback(session).catch(() => {})
}
