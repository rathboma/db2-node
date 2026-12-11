import { Db2Error, Db2SqlError } from '../errors'
import type { IsolationLevel, Session } from '../session'
import {
  call,
  commit,
  execute,
  executeBatch,
  query,
  rollback,
  withServerMessage,
} from '../statement'
import type {
  ArrayRowOptions,
  ObjectRow,
  ObjectRowOptions,
  BatchOptions,
  BatchResult,
  CallOptions,
  CallResult,
  ExecuteResult,
  QueryOptions,
  QueryResult,
} from '../statement'
import { executeArgs } from './arguments'
import type { QueryArgs, QueryArgsWith } from './arguments'
import { cancellable } from './request-options'
import type { ExecuteOptions } from './request-options'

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
  private serverRollback: Db2SqlError | undefined
  private readonly inFlight = new Set<Promise<unknown>>()

  /** @internal */
  constructor(
    private readonly session: Session,
    /** Isolation the transaction's statements run at. */
    readonly isolation: IsolationLevel,
    /** session.transaction.endedUnitsOfWork when the transaction began. */
    private readonly startedAt: number,
  ) {}

  /** Run an SQL statement that returns no rows, in this transaction. */
  execute(sql: string, options?: ExecuteOptions): Promise<ExecuteResult>
  execute(sql: string, values: readonly unknown[], options?: ExecuteOptions): Promise<ExecuteResult>
  execute(
    sql: string,
    second?: readonly unknown[] | ExecuteOptions,
    third?: ExecuteOptions,
  ): Promise<ExecuteResult> {
    return this.track(() => {
      const [values, options] = executeArgs(second, third)
      return cancellable(options, (r) => execute(this.session, sql, values, r))
    })
  }

  /** Run an SQL statement in this transaction and read every row. */
  query<R extends object = ObjectRow>(
    sql: string,
    ...args: QueryArgs<ObjectRowOptions & ExecuteOptions>
  ): Promise<QueryResult<R>>
  query<R extends unknown[] = unknown[]>(
    sql: string,
    ...args: QueryArgsWith<ArrayRowOptions & ExecuteOptions>
  ): Promise<QueryResult<R>>
  query(sql: string, ...args: QueryArgs<QueryOptions & ExecuteOptions>): Promise<QueryResult>
  query(
    sql: string,
    second?: readonly unknown[] | (QueryOptions & ExecuteOptions),
    third?: QueryOptions & ExecuteOptions,
  ): Promise<QueryResult> {
    return this.track(() => {
      const [values, options] = executeArgs(second, third)
      return cancellable(options, (r) => query(this.session, sql, values, { ...options, ...r }))
    })
  }

  /** Run a statement once per row of values, in this transaction; see Connection.executeBatch. */
  executeBatch(
    sql: string,
    rows: readonly (readonly unknown[])[],
    options: BatchOptions & ExecuteOptions = {},
  ): Promise<BatchResult> {
    return this.track(() =>
      cancellable(options, (r) => executeBatch(this.session, sql, rows, { ...options, ...r })),
    )
  }

  /** Call a stored procedure in this transaction; see Connection.call. */
  call(sql: string, options?: CallOptions & ExecuteOptions): Promise<CallResult>
  call(
    sql: string,
    values: readonly unknown[],
    options?: CallOptions & ExecuteOptions,
  ): Promise<CallResult>
  call(
    sql: string,
    second?: readonly unknown[] | (CallOptions & ExecuteOptions),
    third?: CallOptions & ExecuteOptions,
  ): Promise<CallResult> {
    return this.track(() => {
      const [values, options] = executeArgs(second, third)
      return cancellable(options, (r) => call(this.session, sql, values, { ...options, ...r }))
    })
  }

  private track<T>(run: () => Promise<T>): Promise<T> {
    let running: Promise<T>
    try {
      this.checkUsable()
      running = withServerMessage(this.session, run)
    } catch (err) {
      return Promise.reject(err)
    }
    running = running.catch((err: unknown) => {
      if (err instanceof Db2SqlError && err.sqlstate.startsWith('40')) this.serverRollback ??= err
      throw err
    })
    const tracked = running.finally(() => this.inFlight.delete(tracked))
    tracked.catch(() => {})
    this.inFlight.add(tracked)
    return running
  }

  /**
   * @internal Throws if the transaction can no longer run statements or
   * commit: it ended, or the server ended its unit of work (a deadlock or
   * lock timeout rolls it back, SQLSTATE class 40), after which statements
   * would run, and be committed, in a new one.
   */
  checkUsable(): void {
    if (this.ended) throw new Db2Error('the transaction has already ended')
    if (this.serverRollback || this.session.transaction.endedUnitsOfWork !== this.startedAt) {
      throw new Db2Error('the server rolled back the transaction after an earlier error', {
        cause: this.serverRollback,
      })
    }
  }

  /** @internal Wait for statements the callback started and did not await. */
  async settle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight])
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
  const state = session.transaction
  const saved = { autocommit: session.autocommit, isolation: session.isolation }
  // Switched before waiting, so statements called from now on join the
  // transaction instead of committing themselves.
  const isolation = options.isolation ?? saved.isolation
  session.isolation = isolation
  session.autocommit = false
  state.sqlCommitAllowed = false
  try {
    // Statements queued earlier finish first, so their changes are known.
    await session.whenIdle()
    if (state.uncommittedUpdates) {
      throw new Db2Error(
        'the connection has uncommitted changes: commit or roll back before starting a transaction',
      )
    }
    const tx = new Transaction(session, isolation, state.endedUnitsOfWork)
    let result: T
    try {
      result = await fn(tx)
      await tx.settle()
      tx.checkUsable()
    } catch (err) {
      tx.end()
      await tx.settle()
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
    state.sqlCommitAllowed = true
    session.autocommit = saved.autocommit
    session.isolation = saved.isolation
  }
}

/** Roll back unless the session is gone; the error that got us here matters more. */
async function rollbackQuietly(session: Session): Promise<void> {
  if (session.state === 'closed' || session.state === 'failed') return
  await rollback(session).catch(() => {})
}
