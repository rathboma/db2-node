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
  const target = {
    host: opts.host,
    port: opts.port,
    ssl: opts.ssl === false ? false : opts.ssl,
    connectTimeout: opts.connectTimeout,
    trace: opts.trace,
  }
  const transport = await connectSocket({
    ...target,
    signal: opts.signal,
    keepAlive: opts.keepAlive,
  })
  // INTRDBRQS goes on a short-lived connection of its own.
  const connector = (signal: AbortSignal) => connectSocket({ ...target, signal, keepAlive: false })
  return Session.open(transport, opts, connector)
}
