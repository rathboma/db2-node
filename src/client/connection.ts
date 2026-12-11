import { Db2Error } from '../errors'
import { checkIsolation } from '../session'
import type { ClientInfo, IsolationLevel, ServerProfile, Session } from '../session'
import {
  PreparedStatement,
  checkQueryOptions,
  commit,
  execute,
  openQuery,
  query,
  rollback,
  setSpecialRegisters,
} from '../statement'
import type {
  Cursor,
  DefaultQueryOptions,
  ExecuteResult,
  QueryOptions,
  QueryResult,
  RowOf,
} from '../statement'
import { RowStream } from './stream'
import type { StreamOptions } from './stream'
import { executeArgs } from './arguments'
import { runTransaction } from './transaction'
import type { Transaction, TransactionOptions } from './transaction'

export interface ExecuteOptions {
  /**
   * Abort the statement. While it waits for an earlier one this just rejects;
   * once it was sent, aborting closes the connection, because the reply
   * can no longer be matched (cancellation without that comes later).
   */
  signal?: AbortSignal
}

/** Each connection's session, for the layers above; not part of the public API. */
const sessions = new WeakMap<Connection, Session>()

/** The session behind a connection. Internal: not exported from the package. */
export function sessionOf(connection: Connection): Session {
  const session = sessions.get(connection)
  if (!session) throw new TypeError('not a connection made by connect()')
  return session
}

/** An open connection to a Db2 database. */
export class Connection {
  /** True while transaction() runs. */
  #inTransaction = false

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
  execute(
    sql: string,
    second?: readonly unknown[] | ExecuteOptions,
    third?: ExecuteOptions,
  ): Promise<ExecuteResult> {
    try {
      const [values, options] = executeArgs(second, third)
      return execute(sessionOf(this), sql, values, options)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /**
   * Run an SQL statement and read every row. `values` fill `?` parameter
   * markers. Rows are objects keyed by column name (or arrays with
   * `rowMode: 'array'`); `columns` describes them. A statement that returns
   * no rows is run too, and `rowCount` says how many rows it changed.
   */
  query<O extends QueryOptions = DefaultQueryOptions>(
    sql: string,
    options?: O,
  ): Promise<QueryResult<RowOf<O>>>
  query<O extends QueryOptions = DefaultQueryOptions>(
    sql: string,
    values: readonly unknown[],
    options?: O,
  ): Promise<QueryResult<RowOf<O>>>
  query(
    sql: string,
    second?: readonly unknown[] | QueryOptions,
    third?: QueryOptions,
  ): Promise<QueryResult> {
    try {
      const [values, options] = executeArgs(second, third)
      return query(sessionOf(this), sql, values, options)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /**
   * Open a cursor on a query, to read its rows a block at a time
   * (`next()`, `nextRows()`, `for await`) with `columns` known up front.
   * Close it, or read it to the end, to free its server cursor. A statement
   * that returns no rows is refused without being run.
   */
  cursor<O extends QueryOptions = DefaultQueryOptions>(
    sql: string,
    options?: O,
  ): Promise<Cursor<RowOf<O>>>
  cursor<O extends QueryOptions = DefaultQueryOptions>(
    sql: string,
    values: readonly unknown[],
    options?: O,
  ): Promise<Cursor<RowOf<O>>>
  cursor(
    sql: string,
    second?: readonly unknown[] | QueryOptions,
    third?: QueryOptions,
  ): Promise<Cursor> {
    try {
      const [values, options] = executeArgs(second, third)
      return openQuery(sessionOf(this), sql, values, options)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /**
   * The rows of a query as a Node `Readable` in object mode, which is also
   * an async iterable: `for await (const row of conn.stream(sql))`. The
   * query opens on the first read; leaving the loop early, or destroying
   * the stream, closes the cursor on the server. Errors come as the
   * stream's `'error'` (or the loop's exception). A statement that returns
   * no rows is refused without being run.
   */
  stream<O extends QueryOptions & StreamOptions = DefaultQueryOptions>(
    sql: string,
    options?: O,
  ): RowStream<RowOf<O>>
  stream<O extends QueryOptions & StreamOptions = DefaultQueryOptions>(
    sql: string,
    values: readonly unknown[],
    options?: O,
  ): RowStream<RowOf<O>>
  stream(
    sql: string,
    second?: readonly unknown[] | (QueryOptions & StreamOptions),
    third?: QueryOptions & StreamOptions,
  ): RowStream {
    const [values, options] = executeArgs(second, third)
    const session = sessionOf(this)
    checkQueryOptions(options)
    const { highWaterMark, ...queryOptions } = options
    return new RowStream(() => openQuery(session, sql, values, queryOptions), {
      highWaterMark,
      signal: options.signal,
    })
  }

  /**
   * Prepare a statement to run many times with different values. It holds
   * a package section on the server until `close()`.
   */
  prepare(sql: string, options: ExecuteOptions = {}): Promise<PreparedStatement> {
    return PreparedStatement.prepare(sessionOf(this), sql, options)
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
    if (on) await commit(session, options)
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
    return await commit(sessionOf(this), options)
  }

  /** Roll back the open unit of work (with autocommit off). */
  async rollback(options: ExecuteOptions = {}): Promise<void> {
    this.checkNoTransaction('roll back')
    return await rollback(sessionOf(this), options)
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
    this.#inTransaction = true
    try {
      return await runTransaction(sessionOf(this), fn, options)
    } finally {
      this.#inTransaction = false
    }
  }

  /** Set the default schema for unqualified names, exactly as stored (case-sensitive). */
  setSchema(schema: string, options: ExecuteOptions = {}): Promise<void> {
    return setSpecialRegisters(sessionOf(this), { schema }, options)
  }

  /** Set the schemas searched for unqualified functions, types and procedures. */
  setPath(path: readonly string[], options: ExecuteOptions = {}): Promise<void> {
    return setSpecialRegisters(sessionOf(this), { path }, options)
  }

  /** Set client information shown in monitoring; unset fields keep their value. */
  async setClientInfo(clientInfo: ClientInfo, options: ExecuteOptions = {}): Promise<void> {
    if (clientInfo === null || typeof clientInfo !== 'object')
      throw new TypeError('clientInfo must be an object')
    return await setSpecialRegisters(sessionOf(this), { clientInfo }, options)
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
    if (this.#inTransaction) throw new Db2Error(`cannot ${action} while a transaction() is running`)
  }
}
