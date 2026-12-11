// Pool settings and their checks. See README.md#6-public-api-srcclient-srcindexts.

export interface PoolOptions {
  /** Most connections open at once, leased, idle, or being opened or reset. Default 10. */
  max?: number
  /** Idle connections that are never closed for being idle. Not opened ahead of time. Default 0. */
  min?: number
  /** Close an idle connection (beyond `min` idle ones) after this many ms. 0 keeps them. Default 30000. */
  idleTimeout?: number
  /** Reject acquire() after waiting this many ms for a connection. 0 waits forever. Default 30000. */
  acquireTimeout?: number
  /**
   * Check a connection with a round trip before handing it out when it has
   * been idle this many ms; 0 checks every time. Default 5000.
   */
  validateAfter?: number
}

export interface AcquireOptions {
  /** Stop waiting for a connection. */
  signal?: AbortSignal
}

/** Connections in use and waiting, for monitoring. */
export interface PoolStats {
  /**
   * Connections counted against `max`: leased, idle, and being opened,
   * validated or reset. A leased connection the server dropped counts until
   * it is released.
   */
  size: number
  idle: number
  leased: number
  /** acquire() calls waiting for a connection. */
  waiting: number
}

const DEFAULTS = {
  max: 10,
  min: 0,
  idleTimeout: 30_000,
  acquireTimeout: 30_000,
  validateAfter: 5_000,
}
export function checkPoolOptions(options: PoolOptions): Required<PoolOptions> {
  if (options === null || typeof options !== 'object')
    throw new TypeError('pool options must be an object')
  const out = { ...DEFAULTS, ...options }
  const count = (name: keyof PoolOptions, min: number) => {
    const v = out[name]
    if (!Number.isInteger(v) || v < min)
      throw new RangeError(`${name} must be a whole number, ${min} or more`)
  }
  count('max', 1)
  count('min', 0)
  if (out.min > out.max) throw new RangeError('min must not be more than max')
  for (const name of ['idleTimeout', 'acquireTimeout', 'validateAfter'] as const) {
    const v = out[name]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0)
      throw new RangeError(`${name} must be a number of milliseconds, 0 or more`)
  }
  return out
}
