import { registerCodePointNames } from '../trace'
import { CODE_POINT_NAMES } from '../protocol/ddm'
import { connectSocket } from '../transport'
import { normalizeOptions } from './options'
import type { ConnectOptions } from './options'
import { Session } from './session'

/**
 * Open a socket to the server and run the connect handshake. Rejects with
 * Db2ConnectionError, Db2AuthenticationError or Db2ReplyError.
 */
export async function openSession(options: ConnectOptions): Promise<Session> {
  const opts = normalizeOptions(options)
  registerCodePointNames(CODE_POINT_NAMES)
  const transport = await connectSocket({
    host: opts.host,
    port: opts.port,
    ssl: opts.ssl === false ? false : opts.ssl,
    connectTimeout: opts.connectTimeout,
    signal: opts.signal,
    keepAlive: opts.keepAlive,
    trace: opts.trace,
  })
  return Session.open(transport, opts)
}
