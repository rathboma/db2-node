import { Db2Error } from '../errors'
import type { ConnectOptions, Session } from '../session'
import type { ExecuteResult } from '../statement'
import { Connection, connect, revoke, sessionOf, transactionRunning } from './connection'
import { baselineOf, resetSession, validateSession } from './pool-reset'
import type { Baseline } from './pool-reset'
import type { ExecuteOptions } from './request-options'
import type { Transaction, TransactionOptions } from './transaction'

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

/** A pooled session and the state to put it back to. */
interface Pooled {
  session: Session
  baseline: Baseline
}

interface Idle {
  item: Pooled
  since: number
  timer: ReturnType<typeof setTimeout> | undefined
}

interface Waiter {
  resolve: (conn: Connection) => void
  reject: (err: unknown) => void
  settled: boolean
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
/** How long a released connection may take to finish its requests and reset. */
const RESET_TIMEOUT = 30_000

/**
 * A pool of connections to one database. Lease one with acquire() and give
 * it back with release(), or let use(), execute() and transaction() do both.
 * Each lease is its own Connection handle, and release() revokes it, so a
 * late call from the old holder throws instead of running in the next
 * caller's session. Released connections are reset (open work rolled back,
 * autocommit, isolation and special registers put back) or closed if that
 * fails. Connections the server drops are removed and replaced on demand.
 */
export class Pool {
  private readonly settings: Required<PoolOptions>
  private readonly idle: Idle[] = []
  private readonly leased = new Map<Connection, Pooled>()
  private readonly waiters: Waiter[] = []
  /** Connections being opened, validated or reset. */
  private busy = 0
  /** Opens, validations and resets under way, for close() to wait on. */
  private readonly tasks = new Set<Promise<unknown>>()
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
    this.checkOpen()
    options.signal?.throwIfAborted()
    for (;;) {
      const entry = this.idle.pop()
      if (!entry) break
      clearTimeout(entry.timer)
      const stale = Date.now() - entry.since >= this.settings.validateAfter
      if (stale && !(await this.track(validateSession(entry.item.session, VALIDATE_TIMEOUT)))) {
        void entry.item.session.close().catch(() => {})
        continue
      }
      if (this.closing) {
        void entry.item.session.close().catch(() => {})
        this.checkOpen()
      }
      return this.lease(entry.item)
    }
    if (this.stats.size >= this.settings.max) return this.wait(options.signal)
    let item: Pooled
    try {
      item = await this.open()
    } catch (err) {
      // Callers queued behind this open still deserve a try of their own.
      this.replaceForWaiter()
      throw err
    }
    if (this.closing) {
      void item.session.close().catch(() => {})
      this.checkOpen()
    }
    return this.lease(item)
  }

  /**
   * Give a leased connection back. The handle stops working at once; the
   * connection is reset in the background, then handed to the next caller
   * or closed if it cannot be made clean.
   */
  release(conn: Connection): void {
    const item = this.leased.get(conn)
    if (!item) throw new Db2Error('the connection is not leased from this pool')
    this.leased.delete(conn)
    const running = () => transactionRunning(conn)
    revoke(conn)
    void this.recycle(item, running)
  }

  /** Run `fn` with a leased connection and release it afterwards, whatever happens. */
  async use<T>(fn: (conn: Connection) => Promise<T> | T, options: AcquireOptions = {}): Promise<T> {
    const conn = await this.acquire(options)
    try {
      return await fn(conn)
    } finally {
      if (this.leased.has(conn)) this.release(conn)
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
   * connections close, and connections being opened, validated or reset
   * close when that ends; resolves once those are closed. Leased ones close
   * when they are released.
   */
  async close(): Promise<void> {
    this.closing = true
    for (const w of this.waiters.splice(0)) w.reject(new Db2Error('the pool is closed'))
    const idle = this.idle.splice(0)
    for (const entry of idle) clearTimeout(entry.timer)
    await Promise.all(idle.map((entry) => entry.item.session.close().catch(() => {})))
    while (this.tasks.size > 0) await Promise.allSettled([...this.tasks])
  }

  private checkOpen() {
    if (this.closing) throw new Db2Error('the pool is closed')
  }

  /** Count `work` in `busy` and let close() wait for it. */
  private track<T>(work: Promise<T>): Promise<T> {
    this.busy++
    const tracked = work.finally(() => {
      this.busy--
      this.tasks.delete(tracked)
    })
    this.tasks.add(tracked)
    return tracked
  }

  private open(): Promise<Pooled> {
    return this.track(
      (async () => {
        const conn = await this.openConnection(this.connectOptions)
        const session = sessionOf(conn)
        // The pool hands out handles of its own; this one is not used again.
        revoke(conn)
        if (this.closing) {
          await session.close().catch(() => {})
          throw new Db2Error('the pool is closed')
        }
        session.onClose(() => this.forget(session))
        return { session, baseline: baselineOf(session) }
      })(),
    )
  }

  private lease(item: Pooled): Connection {
    const conn = Connection.fromSession(item.session)
    this.leased.set(conn, item)
    return conn
  }

  private wait(signal: AbortSignal | undefined): Promise<Connection> {
    return new Promise<Connection>((resolve, reject) => {
      const { acquireTimeout } = this.settings
      const timer =
        acquireTimeout > 0
          ? setTimeout(
              () =>
                waiter.reject(new Db2Error(`no connection was free within ${acquireTimeout} ms`)),
              acquireTimeout,
            )
          : undefined
      const onAbort = () => waiter.reject(signal!.reason)
      const settle = () => {
        waiter.settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        const i = this.waiters.indexOf(waiter)
        if (i >= 0) this.waiters.splice(i, 1)
      }
      const waiter: Waiter = {
        settled: false,
        resolve: (conn) => {
          if (waiter.settled) return
          settle()
          resolve(conn)
        },
        reject: (err) => {
          if (waiter.settled) return
          settle()
          reject(err)
        },
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  /** Give a clean connection to the first waiter still waiting, else to the idle list. */
  private handOff(item: Pooled): void {
    if (this.closing) {
      void item.session.close().catch(() => {})
      return
    }
    const waiter = this.waiters.find((w) => !w.settled)
    if (waiter) waiter.resolve(this.lease(item))
    else this.addIdle(item)
  }

  /** Reset a released connection and pass it on, or close it and open a replacement for a waiter. */
  private async recycle(item: Pooled, transactionRunning: () => boolean): Promise<void> {
    const clean =
      !this.closing &&
      (await this.track(
        resetSession(item.session, item.baseline, transactionRunning, RESET_TIMEOUT),
      ))
    if (clean && !this.closing) {
      this.handOff(item)
      return
    }
    void item.session.close().catch(() => {})
    this.replaceForWaiter()
  }

  /** Capacity came free while callers wait: open a connection for them. */
  private replaceForWaiter(): void {
    if (this.closing || this.waiters.length === 0) return
    if (this.stats.size >= this.settings.max) return
    this.open().then(
      (item) => this.handOff(item),
      (err: unknown) => this.waiters[0]?.reject(err),
    )
  }

  private addIdle(item: Pooled): void {
    const entry: Idle = { item, since: Date.now(), timer: undefined }
    const { idleTimeout } = this.settings
    if (idleTimeout > 0) {
      entry.timer = setTimeout(() => this.trim(entry), idleTimeout)
      entry.timer.unref?.()
    }
    this.idle.push(entry)
  }

  /** Close an idle connection that timed out, unless that would leave fewer than `min` idle. */
  private trim(entry: Idle): void {
    const i = this.idle.indexOf(entry)
    if (i < 0 || this.idle.length <= this.settings.min) return
    this.idle.splice(i, 1)
    void entry.item.session.close().catch(() => {})
  }

  /** The server dropped a connection: stop offering it, and use the capacity for a waiter. */
  private forget(session: Session): void {
    const i = this.idle.findIndex((e) => e.item.session === session)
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
