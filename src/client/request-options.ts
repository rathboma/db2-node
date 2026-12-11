import { Db2CancelledError } from '../errors'

/** Options every statement method takes. */
export interface ExecuteOptions {
  /**
   * Cancel the statement. Once it was sent, the server is asked to
   * interrupt it: it fails with Db2SqlError code `CANCELLED` (SQLCODE
   * -952), or completes if it finished first, and the connection stays
   * usable. Still queued, it rejects with Db2CancelledError. Where the
   * server cannot be interrupted, the connection is closed and the
   * statement rejects with Db2CancelledError (or Db2ConnectionError if the
   * interrupt itself failed).
   */
  signal?: AbortSignal
  /** Cancel the statement after this many ms, counted from the call (queue time included). */
  timeout?: number
}

/** ExecuteOptions as the session takes them: the timeout folded into the signal. */
export interface SessionRequest {
  signal?: AbortSignal
}

export function requestOptions(options: ExecuteOptions): SessionRequest {
  const { signal, timeout } = options
  if (timeout === undefined) return { signal }
  if (typeof timeout !== 'number' || !(timeout > 0) || !Number.isFinite(timeout)) {
    throw new RangeError('timeout must be a positive number of milliseconds')
  }
  const timer = AbortSignal.timeout(timeout)
  return { signal: signal ? AbortSignal.any([signal, timer]) : timer }
}

/**
 * Run a session call with `options`, reporting a rejection with the abort
 * reason (the call was still queued, or the driver gave up waiting) as
 * Db2CancelledError, so every cancel has `code: 'CANCELLED'`.
 */
export async function cancellable<T>(
  options: ExecuteOptions,
  run: (request: SessionRequest) => Promise<T>,
): Promise<T> {
  const request = requestOptions(options)
  try {
    return await run(request)
  } catch (err) {
    const signal = request.signal
    if (!signal?.aborted || err !== signal.reason) throw err
    const timedOut = err instanceof DOMException && err.name === 'TimeoutError'
    const after = options.timeout === undefined ? '' : ` after ${options.timeout} ms`
    const message = timedOut ? `the statement timed out${after}` : 'the statement was cancelled'
    throw new Db2CancelledError(message, { cause: err, timedOut })
  }
}
