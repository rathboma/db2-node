import { readFile } from 'node:fs/promises'
import { Db2ConnectionError } from '../errors'
import { openSession, parseConnectionString } from '../session'
import type { ConnectOptions } from '../session'
import { setSpecialRegisters } from '../statement'
import { Connection } from './connection'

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
