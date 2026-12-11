import { Db2Error } from '../errors'
import type { ConnectOptions, Session } from '../session'
import type {
  ArrayRowOptions,
  ExecuteResult,
  ObjectRow,
  ObjectRowOptions,
  QueryOptions,
  QueryResult,
} from '../statement'
import { executeArgs } from './arguments'
import type { QueryArgs, QueryArgsWith } from './arguments'
import { connect } from './connect'
import { Connection, revoke, sessionOf, transactionRunning } from './connection'
import { baselineOf, resetSession, validateSession } from './pool-reset'
import type { Baseline } from './pool-reset'
import { cancellable } from './request-options'
import type { ExecuteOptions } from './request-options'
import type { Transaction, TransactionOptions } from './transaction'
import { checkPoolOptions } from './pool-options'
import type { AcquireOptions, PoolOptions, PoolStats } from './pool-options'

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
      const { item } = entry
      if (Date.now() - entry.since >= this.settings.validateAfter) {
        // Counted in busy until it is leased or closed, with no gap between.
        this.busy++
        const ok = await this.task(validateSession(item.session, VALIDATE_TIMEOUT))
        this.busy--
        if (!ok || this.closing) {
          this.closeSession(item.session)
          if (this.closing) this.checkOpen()
          continue
        }
      }
      return this.lease(item)
    }
    // Callers already waiting go first.
    if (this.waiters.length > 0 || this.stats.size >= this.settings.max) {
      return this.wait(options.signal)
    }
    this.busy++
    let item: Pooled
    try {
      item = await this.task(this.open())
    } catch (err) {
      this.busy--
      // Callers queued behind this open still deserve a try of their own.
      this.replaceForWaiter()
      throw err
    }
    this.busy--
    if (this.closing) {
      this.closeSession(item.session)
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
    this.busy++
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

  /**
   * Run a statement that returns no rows on any connection. `signal` and
   * `timeout` cover the wait for a connection too.
   */
  execute(sql: string, options?: ExecuteOptions): Promise<ExecuteResult>
  execute(sql: string, values: readonly unknown[], options?: ExecuteOptions): Promise<ExecuteResult>
  async execute(
    sql: string,
    second?: readonly unknown[] | ExecuteOptions,
    third?: ExecuteOptions,
  ): Promise<ExecuteResult> {
    const [values, options] = executeArgs(second, third)
    return await cancellable(options, (r) => this.use((c) => c.execute(sql, values, r), r))
  }

  /** Run a statement and read every row, on any connection; see Connection.query(). */
  query<R extends object = ObjectRow>(
    sql: string,
    ...args: QueryArgs<ObjectRowOptions & ExecuteOptions>
  ): Promise<QueryResult<R>>
  query<R extends unknown[] = unknown[]>(
    sql: string,
    ...args: QueryArgsWith<ArrayRowOptions & ExecuteOptions>
  ): Promise<QueryResult<R>>
  query(sql: string, ...args: QueryArgs<QueryOptions & ExecuteOptions>): Promise<QueryResult>
  async query(
    sql: string,
    second?: readonly unknown[] | (QueryOptions & ExecuteOptions),
    third?: QueryOptions & ExecuteOptions,
  ): Promise<QueryResult> {
    const [values, options] = executeArgs(second, third)
    return await cancellable(options, (r) =>
      this.use((c) => c.query(sql, values, { ...options, timeout: undefined, ...r }), r),
    )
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
   * close when that ends; resolves once all of those are closed. Leased ones close
   * when they are released.
   */
  async close(): Promise<void> {
    this.closing = true
    for (const w of this.waiters.splice(0)) w.reject(new Db2Error('the pool is closed'))
    const idle = this.idle.splice(0)
    for (const entry of idle) clearTimeout(entry.timer)
    for (const entry of idle) this.closeSession(entry.item.session)
    while (this.tasks.size > 0) await Promise.allSettled([...this.tasks])
  }

  private checkOpen() {
    if (this.closing) throw new Db2Error('the pool is closed')
  }

  /** Let close() wait for `work`. Callers count the connection in `busy` themselves. */
  private task<T>(work: Promise<T>): Promise<T> {
    const tracked = work.finally(() => this.tasks.delete(tracked))
    this.tasks.add(tracked)
    return tracked
  }

  /** Close a session in the background; close() waits for it. */
  private closeSession(session: Session): void {
    void this.task(session.close().catch(() => {}))
  }

  /** Open a connection. The caller counts it in `busy` while this runs. */
  private async open(): Promise<Pooled> {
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
      this.closeSession(item.session)
      return
    }
    const waiter = this.waiters.find((w) => !w.settled)
    if (waiter) waiter.resolve(this.lease(item))
    else this.addIdle(item)
  }

  /**
   * Reset a released connection and pass it on, or close it and open a
   * replacement for a waiter. Counted in `busy` from release() until it is
   * handed on or closed.
   */
  private async recycle(item: Pooled, transactionRunning: () => boolean): Promise<void> {
    const clean =
      !this.closing &&
      (await this.task(
        resetSession(item.session, item.baseline, transactionRunning, RESET_TIMEOUT),
      ))
    this.busy--
    if (clean && !this.closing) {
      this.handOff(item)
      return
    }
    this.closeSession(item.session)
    this.replaceForWaiter()
  }

  /**
   * Capacity came free while callers wait: open a connection for the first
   * of them. If that fails, that caller gets the error and the next one
   * gets a try of its own.
   */
  private replaceForWaiter(): void {
    if (this.closing || this.waiters.length === 0) return
    if (this.stats.size >= this.settings.max) return
    this.busy++
    this.task(this.open()).then(
      (item) => {
        this.busy--
        this.handOff(item)
      },
      (err: unknown) => {
        this.busy--
        this.waiters[0]?.reject(err)
        this.replaceForWaiter()
      },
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
    if (i < 0) return
    if (this.idle.length <= this.settings.min) {
      // Kept for `min`; look again later, as the pool may have grown.
      entry.timer = setTimeout(() => this.trim(entry), this.settings.idleTimeout)
      entry.timer.unref?.()
      return
    }
    this.idle.splice(i, 1)
    this.closeSession(entry.item.session)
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
