import { readFile } from 'node:fs/promises'
import { Db2ConnectionError, Db2Error } from '../errors'
import { checkIsolation, openSession, parseConnectionString } from '../session'
import type { ClientInfo, ConnectOptions, IsolationLevel, ServerProfile, Session } from '../session'
import {
  PreparedStatement,
  call,
  commit,
  execute,
  executeBatch,
  query,
  rollback,
  setSpecialRegisters,
  withServerMessage,
} from '../statement'
import type {
  BatchOptions,
  BatchResult,
  CallOptions,
  CallResult,
  ExecuteResult,
  QueryOptions,
  QueryResult,
} from '../statement'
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
      const session = sessionOf(this)
      return withServerMessage(session, () => execute(session, sql, values, options))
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
  query(sql: string, options?: QueryOptions): Promise<QueryResult>
  query(sql: string, values: readonly unknown[], options?: QueryOptions): Promise<QueryResult>
  query(
    sql: string,
    second?: readonly unknown[] | QueryOptions,
    third?: QueryOptions,
  ): Promise<QueryResult> {
    try {
      const [values, options] = executeArgs(second, third)
      const session = sessionOf(this)
      return withServerMessage(session, () => query(session, sql, values, options))
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /**
   * Run a statement once for each row of values (`INSERT ... VALUES (?, ?)`
   * with many rows), many rows per round trip. Resolves with each row's
   * count; if rows fail, rejects with Db2BatchError. Under autocommit each
   * round trip is committed, so rows before a failure stay.
   */
  executeBatch(
    sql: string,
    rows: readonly (readonly unknown[])[],
    options: BatchOptions = {},
  ): Promise<BatchResult> {
    try {
      const session = sessionOf(this)
      return withServerMessage(session, () => executeBatch(session, sql, rows, options))
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /**
   * Call a stored procedure: `CALL proc(?, ?)`. OUT and INOUT values come
   * back in `outParameters` (by parameter name), and every result set is
   * read into `resultSets`. Give one value per marker; OUT ones are ignored.
   * Under autocommit the call is committed once its result sets are read.
   */
  call(sql: string, options?: CallOptions): Promise<CallResult>
  call(sql: string, values: readonly unknown[], options?: CallOptions): Promise<CallResult>
  call(
    sql: string,
    second?: readonly unknown[] | CallOptions,
    third?: CallOptions,
  ): Promise<CallResult> {
    try {
      const [values, options] = executeArgs(second, third)
      const session = sessionOf(this)
      return withServerMessage(session, () => call(session, sql, values, options))
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /**
   * Prepare a statement to run many times with different values. It holds
   * a package section on the server until `close()`.
   */
  prepare(sql: string, options: ExecuteOptions = {}): Promise<PreparedStatement> {
    const session = sessionOf(this)
    return withServerMessage(session, () => PreparedStatement.prepare(session, sql, options))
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

/**
 * Connect to a Db2 database, with an options object or a CLI-style
 * connection string (`DATABASE=...;HOSTNAME=...;PORT=...;UID=...;PWD=...`).
 */
export async function connect(options: ConnectOptions | string): Promise<Connection> {
  const resolved = await resolveOptions(options)
  const session = await openSession(resolved)
  try {
    await setSpecialRegisters(
      session,
      {
        schema: resolved.currentSchema,
        path: resolved.currentPath,
        clientInfo: resolved.clientInfo,
      },
      { signal: resolved.signal },
    )
  } catch (err) {
    session.destroy()
    throw err
  }
  return Connection.fromSession(session)
}

async function resolveOptions(options: ConnectOptions | string): Promise<ConnectOptions> {
  if (typeof options !== 'string') return options
  const { sslServerCertificate, ...parsed } = parseConnectionString(options)
  if (sslServerCertificate === undefined) return parsed
  let ca: Buffer
  try {
    ca = await readFile(sslServerCertificate)
  } catch (cause) {
    throw new Db2ConnectionError(
      'CONNECT_FAILED',
      `cannot read SSLServerCertificate ${sslServerCertificate}: ${(cause as Error).message}`,
      { cause },
    )
  }
  return { ...parsed, ssl: { ca } }
}
