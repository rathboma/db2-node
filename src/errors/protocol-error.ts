import { Db2Error } from './db2-error'
import type { Db2ErrorOptions } from './db2-error'

export interface ProtocolErrorOptions extends Db2ErrorOptions {
  /** Byte offset of the problem in the buffer being parsed, when known. */
  offset?: number
}

/**
 * The bytes on the wire do not follow DRDA: a bad DSS header, a DDM length
 * that overruns its parent, a missing required parameter. The connection is
 * not usable after a protocol error, because the stream position is lost.
 */
export class Db2ProtocolError extends Db2Error {
  readonly offset: number | undefined

  constructor(message: string, options: ProtocolErrorOptions = {}) {
    super(
      options.offset === undefined ? message : `${message} at offset ${options.offset}`,
      options,
    )
    this.offset = options.offset
  }
}
