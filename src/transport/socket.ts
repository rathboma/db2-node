import net from 'node:net'
import tls from 'node:tls'
import { Db2ConnectionError } from '../errors'
import { StreamTransport } from './stream-transport'
import type { StreamTransportOptions } from './stream-transport'

/** TLS settings. Anything not listed here uses Node's defaults. */
export interface TlsOptions {
  /** Trusted CA certificates (PEM), replacing Node's bundled roots. */
  ca?: string | Buffer | Array<string | Buffer>
  /** Client certificate (PEM), for servers that ask for one. */
  cert?: string | Buffer
  /** Client private key (PEM). */
  key?: string | Buffer
  /** Passphrase for `key`. */
  passphrase?: string
  /** Verify the server certificate. Default true. */
  rejectUnauthorized?: boolean
  /** SNI and certificate host name. Default `host`, unless it is an IP address. */
  servername?: string
  /** Lowest TLS version to accept, e.g. `TLSv1.2`. */
  minVersion?: tls.SecureVersion
}

export interface SocketTransportOptions extends StreamTransportOptions {
  host: string
  port: number
  /** `true` or TLS settings to connect with TLS. Default plain TCP. */
  ssl?: boolean | TlsOptions
  /** Milliseconds allowed for TCP connect plus the TLS handshake. 0 waits forever. Default 30000. */
  connectTimeout?: number
  /** Abort the connect attempt. Rejects with code `CONNECT_ABORTED`. */
  signal?: AbortSignal
  /** TCP keepalive: `false` turns it off, a number sets the initial delay in ms. Default 60000. */
  keepAlive?: boolean | number
}

const DEFAULT_CONNECT_TIMEOUT = 30_000
const DEFAULT_KEEPALIVE_DELAY = 60_000

/**
 * Open a TCP or TLS connection to a Db2 server and wrap it in a transport.
 * Rejects with Db2ConnectionError (`CONNECT_FAILED`, `CONNECT_TIMEOUT` or
 * `CONNECT_ABORTED`).
 */
export function connectSocket(options: SocketTransportOptions): Promise<StreamTransport> {
  return openSocket(options, (socket) => {
    const transport = new StreamTransport(socket, options)
    transport.traceEvent(
      `connected to ${options.host}:${options.port}${options.ssl ? ' (TLS)' : ''}`,
    )
    return transport
  })
}

function configure(socket: net.Socket, options: SocketTransportOptions) {
  socket.setNoDelay(true)
  const keepAlive = options.keepAlive ?? true
  if (keepAlive !== false) {
    socket.setKeepAlive(true, keepAlive === true ? DEFAULT_KEEPALIVE_DELAY : keepAlive)
  }
}

/**
 * Connect and hand the socket to `wrap` in the same tick, so the transport's
 * error listener is attached before the connect listener is removed.
 */
function openSocket<T>(
  options: SocketTransportOptions,
  wrap: (socket: net.Socket) => T,
): Promise<T> {
  const { host, port, signal } = options
  const timeout = options.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT
  const secure = options.ssl !== undefined && options.ssl !== false
  const connectEvent = secure ? 'secureConnect' : 'connect'
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(host, port, signal))
    let socket: net.Socket
    try {
      socket = secure
        ? tls.connect({ ...tlsSettings(host, options.ssl), host, port })
        : net.connect({ host, port })
    } catch (err) {
      // e.g. an invalid port, thrown synchronously by net.connect
      return reject(connectError(host, port, err as NodeJS.ErrnoException))
    }
    const onTimeout = () => done(timeoutError(host, port, timeout))
    const timer = timeout > 0 ? setTimeout(onTimeout, timeout) : undefined
    const onError = (err: NodeJS.ErrnoException) => done(connectError(host, port, err))
    const onAbort = () => done(abortError(host, port, signal!))
    const onConnect = () => done()
    function done(error?: Db2ConnectionError) {
      clearTimeout(timer)
      socket.off('error', onError)
      socket.off(connectEvent, onConnect)
      signal?.removeEventListener('abort', onAbort)
      if (!error) {
        try {
          configure(socket, options)
          return resolve(wrap(socket))
        } catch (err) {
          error = connectError(host, port, err as NodeJS.ErrnoException)
        }
      }
      socket.destroy()
      reject(error)
    }
    socket.once('error', onError)
    socket.once(connectEvent, onConnect)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function abortError(host: string, port: number, signal: AbortSignal) {
  return new Db2ConnectionError('CONNECT_ABORTED', `connecting to ${host}:${port} was aborted`, {
    cause: signal.reason,
  })
}

function timeoutError(host: string, port: number, timeout: number) {
  return new Db2ConnectionError(
    'CONNECT_TIMEOUT',
    `connecting to ${host}:${port} timed out after ${timeout} ms`,
  )
}

function connectError(host: string, port: number, err: NodeJS.ErrnoException) {
  return new Db2ConnectionError(
    'CONNECT_FAILED',
    `cannot connect to ${host}:${port}: ${err.message}`,
    {
      cause: err,
      syscallCode: err.code,
    },
  )
}

function tlsSettings(host: string, ssl: SocketTransportOptions['ssl']): tls.ConnectionOptions {
  const settings: TlsOptions = typeof ssl === 'object' ? ssl : {}
  const servername = settings.servername ?? (net.isIP(host) ? undefined : host)
  return { ...settings, servername }
}
