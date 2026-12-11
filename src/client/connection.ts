import { readFileSync } from 'node:fs'
import { openSession, parseConnectionString } from '../session'
import type { ConnectOptions, ServerProfile, Session } from '../session'

/**
 * An open connection to a Db2 database. Running SQL arrives with the
 * statement layer; for now a connection can report the server and close.
 */
export class Connection {
  /** @internal */
  constructor(readonly session: Session) {}

  /** What the server said about itself while connecting: product, version, CCSIDs. */
  get server(): ServerProfile {
    return this.session.server
  }

  /** True once the connection is closed or has failed. */
  get closed(): boolean {
    const state = this.session.state
    return state === 'closed' || state === 'failed'
  }

  /** Call `listener` once when the connection closes or fails. */
  onClose(listener: (error?: Error) => void): void {
    this.session.onClose(listener)
  }

  /** Close the connection after any running request. Safe to call twice. */
  close(): Promise<void> {
    return this.session.close()
  }
}

/**
 * Connect to a Db2 database, with an options object or a CLI-style
 * connection string (`DATABASE=...;HOSTNAME=...;PORT=...;UID=...;PWD=...`).
 */
export async function connect(options: ConnectOptions | string): Promise<Connection> {
  return new Connection(await openSession(resolveOptions(options)))
}

function resolveOptions(options: ConnectOptions | string): ConnectOptions {
  if (typeof options !== 'string') return options
  const { sslServerCertificate, ...parsed } = parseConnectionString(options)
  if (sslServerCertificate === undefined) return parsed
  return { ...parsed, ssl: { ca: readFileSync(sslServerCertificate) } }
}
