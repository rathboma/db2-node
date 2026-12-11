import { Db2Error } from './db2-error'
import type { Db2ErrorOptions } from './db2-error'

/** Why a connection failed or ended. */
export type ConnectionErrorCode =
  /** The TCP or TLS connection could not be made, e.g. `ECONNREFUSED`. */
  | 'CONNECT_FAILED'
  /** Connecting (TCP plus TLS handshake) took longer than `connectTimeout`. */
  | 'CONNECT_TIMEOUT'
  /** The caller aborted the connect attempt with its AbortSignal. */
  | 'CONNECT_ABORTED'
  /** The socket failed after it was connected, e.g. `ECONNRESET`. */
  | 'SOCKET_ERROR'
  /** The server closed the connection. */
  | 'CLOSED_BY_SERVER'
  /** The driver closed the connection; nothing more can be sent or read. */
  | 'CLOSED'

export interface ConnectionErrorOptions extends Db2ErrorOptions {
  /** Node's error code from the socket, e.g. `ECONNREFUSED`, when there is one. */
  syscallCode?: string
}

/** The network connection to the server failed, timed out or was closed. */
export class Db2ConnectionError extends Db2Error {
  readonly code: ConnectionErrorCode
  readonly syscallCode: string | undefined

  constructor(code: ConnectionErrorCode, message: string, options: ConnectionErrorOptions = {}) {
    super(message, options)
    this.code = code
    this.syscallCode = options.syscallCode
  }
}
