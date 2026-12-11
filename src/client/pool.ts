import { Db2Error } from '../errors'
import { connect } from './connection'
import type { Connection, ExecuteOptions } from './connection'
import type { ConnectOptions } from '../session'
import type { ExecuteResult } from '../statement'
import { baselineOf, resetConnection, validateConnection } from './pool-reset'
import type { Baseline } from './pool-reset'
import type { Transaction, TransactionOptions } from './transaction'

export interface PoolOptions {
  /** Most connections open at once, leased or idle. Default 10. */
  max?: number
  /** Idle connections kept open however long they sit unused. Default 0. */
  min?: number
  /** Close an idle connection (above `min`) after this many ms. 0 keeps them. Default 30000. */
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
  /** Open connections, leased and idle, plus ones being opened. */
  size: number
  idle: number
  leased: number
  /** acquire() calls waiting for a connection. */
  waiting: number
}

interface Idle {
  conn: Connection
  since: number
  timer: ReturnType<typeof setTimeout> | undefined
}

interface Waiter {
  resolve: (conn: Connection) => void
  reject: (err: unknown) => void
}

const DEFAULTS = {
  max: 10,
  min: 0,
  idleTimeout: 30_000,
  acquireTimeout: 30_000,
  validateAfter: 5_000,
}
/** How long a validation round trip may take. */
const VALIDATE_TIMEOUT = 5_000

/**
 * A pool of connections to one database. Lease one with acquire() and give
 * it back with release(), or let use(), execute() and transaction() do both.
 * Released connections are reset (open work rolled back, autocommit,
 * isolation and special registers put back) or closed if that fails, so one
 * caller's state never leaks to the next. Connections the server drops are
 * removed and replaced on demand.
 */
export class Pool {
  private readonly settings: Required<PoolOptions>
  private readonly idle: Idle[] = []
  private readonly leased = new Set<Connection>()
  private readonly waiters: Waiter[] = []
  private readonly baselines = new WeakMap<Connection, Baseline>()
  /** Connections being opened, validated or reset. */
  private busy = 0
  /** Released connections being reset; each will go to a waiter or the idle list. */
  private recycling = 0
  private closing = false

  constructor(
    private readonly connectOptions: ConnectOptions | string,
    options: PoolOptions = {},
    /** @internal How connections are opened; tests replace it. */
    private readonly openConnection: typeof connect = connect,
  ) {
    this.settings = checkPoolOptions(options)
  }

  get stats(): PoolStats {
    return {
      size: this.idle.length + this.leased.size + this.busy,
      idle: this.idle.length,
      leased: this.leased.size,
      waiting: this.waiters.length,
    }
  }

  /** Lease a connection: an idle one, a new one, or the next one released. */
  async acquire(options: AcquireOptions = {}): Promise<Connection> {
    if (this.closing) throw new Db2Error('the pool is closed')
    options.signal?.throwIfAborted()
    for (;;) {
      const entry = this.idle.pop()
      if (!entry) break
      clearTimeout(entry.timer)
      const { conn } = entry
      const stale = Date.now() - entry.since >= this.settings.validateAfter
      if (stale) {
        this.busy++
        const ok = await validateConnection(conn, VALIDATE_TIMEOUT).finally(() => this.busy--)
        if (!ok || this.closing) {
          void conn.close().catch(() => {})
          if (this.closing) throw new Db2Error('the pool is closed')
          continue
        }
      }
      this.leased.add(conn)
      return conn
    }
    // A connection being reset is about to come back: take it rather than open one.
    if (this.recycling > this.waiters.length) return this.wait(options.signal)
    if (this.stats.size < this.settings.max) return this.lease(await this.open())
    return this.wait(options.signal)
  }

  /**
   * Give a leased connection back. It is reset in the background and then
   * handed to the next caller, or closed if it cannot be made clean. Do not
   * use it afterwards.
   */
  release(conn: Connection): void {
    if (!this.leased.delete(conn)) throw new Db2Error('the connection is not leased from this pool')
    this.busy++
    this.recycling++
    void this.recycle(conn)
  }

  /** Run `fn` with a leased connection and release it afterwards, whatever happens. */
  async use<T>(fn: (conn: Connection) => Promise<T> | T, options: AcquireOptions = {}): Promise<T> {
    const conn = await this.acquire(options)
    try {
      return await fn(conn)
    } finally {
      this.release(conn)
    }
  }

  /** Run a statement that returns no rows on any connection. */
  execute(sql: string, options: ExecuteOptions = {}): Promise<ExecuteResult> {
    return this.use((conn) => conn.execute(sql, options))
  }

  /** Run `fn` in a transaction on one connection; see Connection.transaction(). */
  transaction<T>(
    fn: (tx: Transaction) => Promise<T> | T,
    options: TransactionOptions = {},
  ): Promise<T> {
    return this.use((conn) => conn.transaction(fn, options))
  }

  /**
   * Stop handing out connections: waiting acquire() calls reject, idle
   * connections close now, and leased ones close when they are released.
   */
  async close(): Promise<void> {
    this.closing = true
    for (const w of this.waiters.splice(0)) w.reject(new Db2Error('the pool is closed'))
    const idle = this.idle.splice(0)
    for (const entry of idle) clearTimeout(entry.timer)
    await Promise.all(idle.map((entry) => entry.conn.close().catch(() => {})))
  }

  private async open(): Promise<Connection> {
    this.busy++
    try {
      const conn = await this.openConnection(this.connectOptions)
      this.baselines.set(conn, baselineOf(conn))
      conn.onClose(() => this.forget(conn))
      return conn
    } finally {
      this.busy--
    }
  }

  private lease(conn: Connection): Connection {
    if (this.closing) {
      void conn.close().catch(() => {})
      throw new Db2Error('the pool is closed')
    }
    this.leased.add(conn)
    return conn
  }

  private wait(signal: AbortSignal | undefined): Promise<Connection> {
    return new Promise<Connection>((resolve, reject) => {
      const { acquireTimeout } = this.settings
      const timer =
        acquireTimeout > 0
          ? setTimeout(
              () => fail(new Db2Error(`no connection was free within ${acquireTimeout} ms`)),
              acquireTimeout,
            )
          : undefined
      const onAbort = () => fail(signal!.reason)
      const done = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        const i = this.waiters.indexOf(waiter)
        if (i >= 0) this.waiters.splice(i, 1)
      }
      const fail = (err: unknown) => {
        done()
        reject(err)
      }
      const waiter: Waiter = {
        resolve: (conn) => {
          done()
          resolve(conn)
        },
        reject: fail,
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  /**
   * Reset a released connection and pass it on, or close it and open a
   * replacement for a waiter. Counted in `busy` from release() until here.
   */
  private async recycle(conn: Connection): Promise<void> {
    const reset = this.closing
      ? Promise.resolve(false)
      : resetConnection(conn, this.baselines.get(conn)!)
    const clean = await reset.finally(() => {
      this.busy--
      this.recycling--
    })
    if (clean && !this.closing) {
      const waiter = this.waiters.shift()
      if (waiter) {
        this.leased.add(conn)
        waiter.resolve(conn)
      } else {
        this.addIdle(conn)
      }
      return
    }
    void conn.close().catch(() => {})
    this.replaceForWaiter()
  }

  /** A connection went away while callers wait: open another for the first of them. */
  private replaceForWaiter(): void {
    if (this.closing || this.waiters.length === 0) return
    if (this.stats.size >= this.settings.max) return
    const waiter = this.waiters.shift()!
    this.open().then(
      (conn) => {
        try {
          waiter.resolve(this.lease(conn))
        } catch (err) {
          waiter.reject(err)
        }
      },
      (err: unknown) => waiter.reject(err),
    )
  }

  private addIdle(conn: Connection): void {
    const entry: Idle = { conn, since: Date.now(), timer: undefined }
    const { idleTimeout } = this.settings
    if (idleTimeout > 0) {
      entry.timer = setTimeout(() => this.trim(entry), idleTimeout)
      entry.timer.unref?.()
    }
    this.idle.push(entry)
  }

  /** Close an idle connection that timed out, unless that would leave fewer than `min`. */
  private trim(entry: Idle): void {
    const i = this.idle.indexOf(entry)
    if (i < 0) return
    if (this.idle.length + this.leased.size <= this.settings.min) return
    this.idle.splice(i, 1)
    void entry.conn.close().catch(() => {})
  }

  /** The server dropped a connection: stop offering it. */
  private forget(conn: Connection): void {
    const i = this.idle.findIndex((e) => e.conn === conn)
    if (i >= 0) {
      clearTimeout(this.idle[i]!.timer)
      this.idle.splice(i, 1)
    }
    queueMicrotask(() => this.replaceForWaiter())
  }
}

/** Create a pool. No connection is opened until the first acquire(). */
export function createPool(
  connectOptions: ConnectOptions | string,
  options: PoolOptions = {},
): Pool {
  return new Pool(connectOptions, options)
}

function checkPoolOptions(options: PoolOptions): Required<PoolOptions> {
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
