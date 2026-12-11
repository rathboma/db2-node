import { Db2Error } from './db2-error'
import type { Db2ErrorOptions } from './db2-error'

export interface ReplyErrorOptions extends Db2ErrorOptions {
  /** Severity code (SVRCOD) of the reply message: 8 error, 16 severe, ... */
  severity?: number
  /** SQLCODE from an SQLCARD that came with the reply, if any. */
  sqlcode?: number
  /** SQLSTATE from that SQLCARD, if any. */
  sqlstate?: string
  /** The server's diagnostic text (SRVDGN), e.g. `ERROR MSG = Parser: Invalid value`. */
  diagnostic?: string
}

/**
 * The server answered a command with a DDM reply message that reports a
 * failure, such as RDBNFNRM (database not found) or CMDCHKRM. `reply` is the
 * reply message's name; `codePoint` is its code point.
 */
export class Db2ReplyError extends Db2Error {
  readonly reply: string
  readonly codePoint: number
  readonly severity: number | undefined
  readonly sqlcode: number | undefined
  readonly sqlstate: string | undefined
  readonly diagnostic: string | undefined

  constructor(reply: string, codePoint: number, message: string, options: ReplyErrorOptions = {}) {
    super(message, options)
    this.reply = reply
    this.codePoint = codePoint
    this.severity = options.severity
    this.sqlcode = options.sqlcode
    this.sqlstate = options.sqlstate
    this.diagnostic = options.diagnostic
  }
}
