import { Db2Error } from '../errors'
import { checkIsolation } from '../session'
import type { ClientInfo, IsolationLevel, ServerProfile, Session } from '../session'
import {
  PreparedStatement,
  call,
  commit,
  execute,
  openQuery,
  executeBatch,
  query,
  rollback,
  setSpecialRegisters,
  withServerMessage,
} from '../statement'
import type {
  ArrayRowOptions,
  BatchOptions,
  BatchResult,
  CallOptions,
  CallResult,
  Cursor,
  ExecuteResult,
  ObjectRow,
  ObjectRowOptions,
  QueryOptions,
  QueryResult,
} from '../statement'
import { executeArgs } from './arguments'
import type { QueryArgs, QueryArgsWith } from './arguments'
import { cancellable, requestOptions } from './request-options'
import { RowStream } from './stream'
import type { ExecuteOptions } from './request-options'
import { runTransaction } from './transaction'
import type { Transaction, TransactionOptions } from './transaction'

/** Each connection's session, for the layers above; not part of the public API. */
const sessions = new WeakMap<Connection, Session>()
/** Pool leases that were released: their handle no longer reaches the session. */
const revoked = new WeakSet<Connection>()

/** Connections with a transaction() running; internal, for the pool. */
const inTransaction = new WeakSet<Connection>()

/** True while `connection.transaction()` runs. Internal: not exported from the package. */
export function transactionRunning(connection: Connection): boolean {
  return inTransaction.has(connection)
}

/** The session behind a connection. Internal: not exported from the package. */
export function sessionOf(connection: Connection): Session {
  const session = sessions.get(connection)
  if (!session) {
    if (revoked.has(connection))
      throw new Db2Error('the connection was released to its pool and cannot be used')
    throw new TypeError('not a connection made by connect()')
  }
  return session
}

/**
 * Cut a pool lease off from its session: every later call on it throws.
 * Internal, for the pool, which hands the session out again in a new handle.
 */
export function revoke(connection: Connection): void {
  if (sessions.delete(connection)) revoked.add(connection)
}

/** An open connection to a Db2 database. */
export class Connection {
  private constructor() {}

  /** @internal Wraps an open session; use connect(). */
  static fromSession(session: Session): Connection {
    const connection = new Connection()
    sessions.set(connection, session)
    return connection
  }

  /** What the server said about itself while connecting: product, version, CCSIDs. */
  get server(): ServerProfile {
    return sessionOf(this).server
  }

  /**
   * Run an SQL statement that returns no rows (DDL, INSERT, UPDATE, DELETE,
   * SET, ...) and commit it. `values` fill `?` parameter markers. Resolves
   * with the number of rows changed and any warnings; rejects with
   * Db2SqlError if the statement fails.
   */
  execute(sql: string, options?: ExecuteOptions): Promise<ExecuteResult>
  execute(sql: string, values: readonly unknown[], options?: ExecuteOptions): Promise<ExecuteResult>
  async execute(
    sql: string,
    second?: readonly unknown[] | ExecuteOptions,
    third?: ExecuteOptions,
  ): Promise<ExecuteResult> {
    const [values, options] = executeArgs(second, third)
    const session = sessionOf(this)
    return await withServerMessage(session, () =>
      cancellable(options, (r) => execute(session, sql, values, r)),
    )
  }

  /**
   * Run an SQL statement and read every row. `values` fill `?` parameter
   * markers. Rows are objects keyed by column name, or arrays with
   * `rowMode: 'array'`; `R` types them. `columns` describes them. A
   * statement that returns no rows is run too, and `rowCount` says how many
   * rows it changed.
   */
  query<R extends object = ObjectRow>(
    sql: string,
    ...args: QueryArgs<ObjectRowOptions & ExecuteOptions>
  ): Promise<QueryResult<R>>
  query<R extends unknown[] = unknown[]>(
    sql: string,
    ...args: QueryArgsWith<ArrayRowOptions & ExecuteOptions>
  ): Promise<QueryResult<R>>
  query(sql: string, ...args: QueryArgs<QueryOptions & ExecuteOptions>): Promise<QueryResult>
  async query(
    sql: string,
    second?: readonly unknown[] | (QueryOptions & ExecuteOptions),
    third?: QueryOptions & ExecuteOptions,
  ): Promise<QueryResult> {
    const [values, options] = executeArgs(second, third)
    const session = sessionOf(this)
    return await withServerMessage(session, () =>
      cancellable(options, (r) => query(session, sql, values, { ...options, ...r })),
    )
  }

  /**
   * Run a statement once for each row of values (`INSERT ... VALUES (?, ?)`
   * with many rows), many rows per round trip. Resolves with each row's
   * count; if rows fail, rejects with Db2BatchError. Under autocommit each
   * round trip is committed, so rows before a failure stay.
   */
  async executeBatch(
    sql: string,
    rows: readonly (readonly unknown[])[],
    options: BatchOptions & ExecuteOptions = {},
  ): Promise<BatchResult> {
    const session = sessionOf(this)
    return await withServerMessage(session, () =>
      cancellable(options, (r) => executeBatch(session, sql, rows, { ...options, ...r })),
    )
  }

  /**
   * Call a stored procedure: `CALL proc(?, ?)`. OUT and INOUT values come
   * back in `outParameters` (by parameter name), and every result set is
   * read into `resultSets`. Give one value per marker; OUT ones are ignored.
   * Under autocommit the call is committed once its result sets are read.
   */
  call(sql: string, options?: CallOptions & ExecuteOptions): Promise<CallResult>
  call(
    sql: string,
    values: readonly unknown[],
    options?: CallOptions & ExecuteOptions,
  ): Promise<CallResult>
  async call(
    sql: string,
    second?: readonly unknown[] | (CallOptions & ExecuteOptions),
    third?: CallOptions & ExecuteOptions,
  ): Promise<CallResult> {
    const [values, options] = executeArgs(second, third)
    const session = sessionOf(this)
    return await withServerMessage(session, () =>
      cancellable(options, (r) => call(session, sql, values, { ...options, ...r })),
    )
  }

  /**
   * Open a cursor on a query, to read its rows a block at a time
   * (`next()`, `nextRows()`, `for await`) with `columns` known up front.
   * Read it to the end or close it, to free its server cursor. A statement
   * that returns no rows is refused without being run. `signal` and
   * `timeout` cover the open and every later fetch.
   */
  cursor<R extends object = ObjectRow>(
    sql: string,
    ...args: QueryArgs<ObjectRowOptions & ExecuteOptions>
  ): Promise<Cursor<R>>
  cursor<R extends unknown[] = unknown[]>(
    sql: string,
    ...args: QueryArgsWith<ArrayRowOptions & ExecuteOptions>
  ): Promise<Cursor<R>>
  cursor(sql: string, ...args: QueryArgs<QueryOptions & ExecuteOptions>): Promise<Cursor>
  async cursor(
    sql: string,
    second?: readonly unknown[] | (QueryOptions & ExecuteOptions),
    third?: QueryOptions & ExecuteOptions,
  ): Promise<Cursor> {
    const [values, options] = executeArgs(second, third)
    return await cancellable(options, (r) =>
      openQuery(sessionOf(this), sql, values, { ...options, ...r }),
    )
  }

  /**
   * The rows of a query as a Node `Readable` in object mode, which is also
   * an async iterable: `for await (const row of conn.stream(sql))`. The
   * query opens on the first read and rows are fetched a query block
   * (`blockSize`) at a time as the reader asks. Leaving the loop early, or
   * destroying the stream, closes the cursor on the server. Every error,
   * bad arguments included, comes as the stream's `'error'` (the loop's
   * exception). A statement that returns no rows is refused without being run.
   */
  stream<R extends object = ObjectRow>(
    sql: string,
    ...args: QueryArgs<ObjectRowOptions & ExecuteOptions>
  ): RowStream<R>
  stream<R extends unknown[] = unknown[]>(
    sql: string,
    ...args: QueryArgsWith<ArrayRowOptions & ExecuteOptions>
  ): RowStream<R>
  stream(sql: string, ...args: QueryArgs<QueryOptions & ExecuteOptions>): RowStream
  stream(
    sql: string,
    second?: readonly unknown[] | (QueryOptions & ExecuteOptions),
    third?: QueryOptions & ExecuteOptions,
  ): RowStream {
    let open: () => Promise<Cursor>
    let signal: AbortSignal | undefined
    let lobStreams = false
    try {
      const [values, options] = executeArgs(second, third)
      lobStreams = options.lobs === 'stream'
      const session = sessionOf(this)
      const request = requestOptions(options)
      signal = request.signal
      open = () => openQuery(session, sql, values, { ...options, ...request })
    } catch (err) {
      open = () => Promise.reject(err)
    }
    return new RowStream(open, signal, lobStreams)
  }

  /**
   * Prepare a statement to run many times with different values. It holds
   * a package section on the server until `close()`.
   */
  async prepare(sql: string, options: ExecuteOptions = {}): Promise<PreparedStatement> {
    const session = sessionOf(this)
    return await withServerMessage(session, () =>
      cancellable(options, (r) => PreparedStatement.prepare(session, sql, r)),
    )
  }

  /**
   * True (the default) when every statement is committed as it runs. With
   * autocommit off, changes stay in the unit of work until commit() or
   * rollback().
   */
  get autocommit(): boolean {
    return sessionOf(this).autocommit
  }

  /**
   * Turn autocommit on or off. Turning it on commits the open unit of work,
   * as JDBC does; autocommit is on from the call, even if that commit fails.
   * Not allowed inside transaction().
   */
  async setAutocommit(on: boolean, options: ExecuteOptions = {}): Promise<void> {
    if (typeof on !== 'boolean') throw new TypeError('autocommit must be a boolean')
    this.checkNoTransaction('change autocommit')
    const session = sessionOf(this)
    if (on === session.autocommit) return
    session.autocommit = on
    if (on) await cancellable(options, (r) => commit(session, r))
  }

  /**
   * Isolation level of statements run from now on: UR, CS (the default),
   * RS or RR. Set it outside transaction(); a transaction can pick its own.
   */
  get isolation(): IsolationLevel {
    return sessionOf(this).isolation
  }

  set isolation(level: IsolationLevel) {
    checkIsolation(level)
    this.checkNoTransaction('change the isolation level')
    sessionOf(this).isolation = level
  }

  /** Commit the open unit of work (with autocommit off). */
  async commit(options: ExecuteOptions = {}): Promise<void> {
    this.checkNoTransaction('commit')
    return await cancellable(options, (r) => commit(sessionOf(this), r))
  }

  /** Roll back the open unit of work (with autocommit off). */
  async rollback(options: ExecuteOptions = {}): Promise<void> {
    this.checkNoTransaction('roll back')
    return await cancellable(options, (r) => rollback(sessionOf(this), r))
  }

  /**
   * Run `fn` in a transaction: its statements are committed together when
   * it resolves, and rolled back when it throws. Resolves with what `fn`
   * returned. Statements run with `conn.execute()` while it is active join
   * the transaction. One transaction at a time per connection; with
   * autocommit off, commit or roll back pending changes first.
   */
  async transaction<T>(
    fn: (tx: Transaction) => Promise<T> | T,
    options: TransactionOptions = {},
  ): Promise<T> {
    if (typeof fn !== 'function') throw new TypeError('transaction() needs a function')
    if (options.isolation !== undefined) checkIsolation(options.isolation)
    this.checkNoTransaction('start a transaction')
    inTransaction.add(this)
    try {
      return await runTransaction(sessionOf(this), fn, options)
    } finally {
      inTransaction.delete(this)
    }
  }

  /** Set the default schema for unqualified names, exactly as stored (case-sensitive). */
  async setSchema(schema: string, options: ExecuteOptions = {}): Promise<void> {
    return await cancellable(options, (r) => setSpecialRegisters(sessionOf(this), { schema }, r))
  }

  /** Set the schemas searched for unqualified functions, types and procedures. */
  async setPath(path: readonly string[], options: ExecuteOptions = {}): Promise<void> {
    return await cancellable(options, (r) => setSpecialRegisters(sessionOf(this), { path }, r))
  }

  /** Set client information shown in monitoring; unset fields keep their value. */
  async setClientInfo(clientInfo: ClientInfo, options: ExecuteOptions = {}): Promise<void> {
    if (clientInfo === null || typeof clientInfo !== 'object')
      throw new TypeError('clientInfo must be an object')
    return await cancellable(options, (r) =>
      setSpecialRegisters(sessionOf(this), { clientInfo }, r),
    )
  }

  /**
   * Cancel the statement running now, if any (statements waiting behind it
   * are not touched): the server interrupts it and it fails with
   * Db2SqlError code `CANCELLED`. Returns false when nothing was running.
   * Where the server cannot interrupt, the connection is closed instead.
   */
  cancel(): boolean {
    return sessionOf(this).cancel()
  }

  /** True once the connection is closed or has failed. */
  get closed(): boolean {
    const state = sessionOf(this).state
    return state === 'closed' || state === 'failed'
  }

  /** Call `listener` once when the connection closes or fails. */
  onClose(listener: (error?: Error) => void): () => void {
    return sessionOf(this).onClose(listener)
  }

  /** Close the connection after any running request. Safe to call twice. */
  close(): Promise<void> {
    return sessionOf(this).close()
  }

  private checkNoTransaction(action: string) {
    if (inTransaction.has(this))
      throw new Db2Error(`cannot ${action} while a transaction() is running`)
  }
}
