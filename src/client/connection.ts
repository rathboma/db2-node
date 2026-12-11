import { readFile } from 'node:fs/promises'
import { Db2ConnectionError } from '../errors'
import { openSession, parseConnectionString } from '../session'
import type { ConnectOptions, ServerProfile, Session } from '../session'
import { executeImmediate } from '../statement'
import type { ExecuteResult } from '../statement'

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
  execute(sql: string, options: ExecuteOptions = {}): Promise<ExecuteResult> {
    return executeImmediate(sessionOf(this), sql, options)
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
}

/**
 * Connect to a Db2 database, with an options object or a CLI-style
 * connection string (`DATABASE=...;HOSTNAME=...;PORT=...;UID=...;PWD=...`).
 */
export async function connect(options: ConnectOptions | string): Promise<Connection> {
  return Connection.fromSession(await openSession(await resolveOptions(options)))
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
