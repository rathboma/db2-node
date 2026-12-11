import { readFile } from 'node:fs/promises'
import { Db2ConnectionError, Db2Error } from '../errors'
import { checkIsolation, openSession, parseConnectionString } from '../session'
import type { ClientInfo, ConnectOptions, IsolationLevel, ServerProfile, Session } from '../session'
import { commit, executeImmediate, rollback, setSpecialRegisters } from '../statement'
import type { ExecuteResult } from '../statement'
import { runTransaction } from './transaction'
import type { Transaction, TransactionOptions } from './transaction'

export interface ExecuteOptions {
  /**
   * Cancel the statement. While it waits for an earlier one this just
   * rejects with the signal's reason. Once sent, the server is asked to
   * interrupt it and the statement fails with Db2SqlError code `CANCELLED`
   * (SQLCODE -952), or completes if it finished first; the connection stays
   * usable. If the server cannot be interrupted, the connection is closed.
   */
  signal?: AbortSignal
  /** Cancel the statement after this many ms, counted from the call (queue time included). */
  timeout?: number
}

/** ExecuteOptions as the session takes them: the timeout folded into the signal. */
export function requestOptions(options: ExecuteOptions): { signal?: AbortSignal } {
  const { signal, timeout } = options
  if (timeout === undefined) return { signal }
  if (typeof timeout !== 'number' || !(timeout > 0) || !Number.isFinite(timeout)) {
    throw new RangeError('timeout must be a positive number of milliseconds')
  }
  const timer = AbortSignal.timeout(timeout)
  return { signal: signal ? AbortSignal.any([signal, timer]) : timer }
}

/** Each connection's session, for the layers above; not part of the public API. */
const sessions = new WeakMap<Connection, Session>()

/** Connections with a transaction() running; internal, for the pool. */
const inTransaction = new WeakSet<Connection>()

/** True while `connection.transaction()` runs. Internal: not exported from the package. */
export function transactionRunning(connection: Connection): boolean {
  return inTransaction.has(connection)
}

/** The session behind a connection. Internal: not exported from the package. */
export function sessionOf(connection: Connection): Session {
  const session = sessions.get(connection)
  if (!session) throw new TypeError('not a connection made by connect()')
  return session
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
   * SET, ...) and commit it. Resolves with the number of rows changed and
   * any warnings; rejects with Db2SqlError if the statement fails.
   */
  async execute(sql: string, options: ExecuteOptions = {}): Promise<ExecuteResult> {
    return await executeImmediate(sessionOf(this), sql, requestOptions(options))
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
    if (on) await commit(session, requestOptions(options))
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
    return await commit(sessionOf(this), requestOptions(options))
  }

  /** Roll back the open unit of work (with autocommit off). */
  async rollback(options: ExecuteOptions = {}): Promise<void> {
    this.checkNoTransaction('roll back')
    return await rollback(sessionOf(this), requestOptions(options))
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
    return await setSpecialRegisters(sessionOf(this), { schema }, requestOptions(options))
  }

  /** Set the schemas searched for unqualified functions, types and procedures. */
  async setPath(path: readonly string[], options: ExecuteOptions = {}): Promise<void> {
    return await setSpecialRegisters(sessionOf(this), { path }, requestOptions(options))
  }

  /** Set client information shown in monitoring; unset fields keep their value. */
  async setClientInfo(clientInfo: ClientInfo, options: ExecuteOptions = {}): Promise<void> {
    if (clientInfo === null || typeof clientInfo !== 'object')
      throw new TypeError('clientInfo must be an object')
    return await setSpecialRegisters(sessionOf(this), { clientInfo }, requestOptions(options))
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
