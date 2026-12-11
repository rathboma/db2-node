import { Db2Error } from './db2-error'
import type { Db2ErrorOptions } from './db2-error'

/**
 * A statement was cancelled (cancel(), its `signal` or its `timeout`)
 * before the server ran it, or the driver gave up on it. `cause` is the
 * abort reason, e.g. a `TimeoutError` DOMException for a timeout. A
 * statement the server interrupted is a Db2SqlError with the same `code`.
 */
export class Db2CancelledError extends Db2Error {
  readonly code = 'CANCELLED' as const
  /** True when the cancel came from a `timeout`. */
  readonly timedOut: boolean

  constructor(message: string, options: Db2ErrorOptions & { timedOut?: boolean } = {}) {
    super(message, options)
    this.timedOut = options.timedOut ?? false
  }
}
