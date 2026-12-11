import { Db2CancelledError, Db2ConnectionError, Db2Error } from '../errors'
import { buildRequestChain, DssType, encodeStreamedDss } from '../protocol/dss'
import type { ChainEntry, ReplyCollector } from '../protocol/dss'
import type { DdmObject } from '../protocol/ddm'
import type { Transport } from '../transport'
import type { TypeOptions } from '../types'
import { handshake } from './handshake'
import { readCancellable } from './cancel'
import { sendInterrupt } from './interrupt'
import type { Connector } from './interrupt'
import { replyGroups } from './replies'
import type { ClientInfo, NormalizedOptions } from './options'
import type { ServerProfile } from './server-profile'
import { SectionPool, packagesFor } from './sections'
import type { IsolationLevel } from './sections'
import { sqlContext } from './sql-context'
import type { SqlContext } from './sql-context'
import { TransactionState } from './transaction-state'

/**
 * `connecting`: handshake in progress. `ready`: idle. `busy`: requests are
 * queued or in flight. `closed`: closed by the caller. `failed`: the
 * connection broke or the conversation lost its place, so nothing more can
 * be sent.
 */
export type SessionState = 'connecting' | 'ready' | 'busy' | 'closed' | 'failed'

export interface RequestOptions {
  /**
   * Abort the request. Aborting while it waits in the queue rejects it at
   * once. Aborting after it was sent asks the server to interrupt it
   * (INTRDBRQS) and still reads its replies, so the session stays usable;
   * the command then reports what the server did (usually SQLCODE -952).
   * Without interrupt support, or if the server does not answer within
   * `cancelGrace`, the session fails instead.
   */
  signal?: AbortSignal
}

export interface CloseOptions {
  /** How long to wait for queued requests before dropping the connection. Default 30000 ms. */
  timeout?: number
}

/** Something that holds a package section on the server until closed. */
export interface SessionResource {
  /** `force`: do not wait for readers (such as LOB streams) to finish. */
  close(options?: { force?: boolean }): Promise<void>
}

/** Special registers set through the driver. */
export interface SessionRegisters {
  schema?: string
  path?: readonly string[]
  clientInfo?: ClientInfo
}

const MAX_CORRELATION_ID = 0xffff
const DEFAULT_CANCEL_GRACE = 10_000
const DEFAULT_CLOSE_TIMEOUT = 30_000

/**
 * One authenticated DRDA conversation on one transport. DRDA allows one
 * request chain in flight at a time, so `request()` calls are queued and run
 * in order.
 */
export class Session {
  private stateValue: Exclude<SessionState, 'busy'> = 'connecting'
  /** Requests queued or in flight. */
  private pending = 0
  private nextId = 1
  private tail: Promise<unknown> = Promise.resolve()
  private failure: Error | undefined
  private profile: ServerProfile | undefined
  private readonly closeListeners = new Set<(error?: Error) => void>()
  private sqlValue: SqlContext | undefined
  private sectionPool: SectionPool
  /** Unit-of-work tracking, autocommit and the RDBCMTOK policy. */
  readonly transaction = new TransactionState()
  /**
   * Special registers the driver last set on this session (schema, path,
   * client info), so a pool can see and restore them. Registers set with
   * SQL text are not tracked.
   */
  readonly registers: SessionRegisters = {}
  /** Type mapping from the connect options; a query's own options win field by field. */
  types: Partial<TypeOptions> = {}
  /**
   * Prepared statements and cursors that are open on this session. They add
   * and remove themselves, so a pool can close what a caller left open.
   */
  readonly openStatements = new Set<SessionResource>()
  /**
   * After a cancel, how long (ms) the server may take to confirm the
   * interrupt, and then again to send the interrupted request's replies,
   * before the connection is dropped. Default 10000.
   */
  cancelGrace = DEFAULT_CANCEL_GRACE
  private interruptServer: ((signal: AbortSignal) => Promise<void>) | undefined
  /** Aborts the request in flight, for cancel(). */
  private inFlight: AbortController | undefined

  private constructor(
    private readonly transport: Transport,
    packageCollection: string | undefined,
  ) {
    this.sectionPool = new SectionPool(packagesFor('LUW', packageCollection))
    // A server that drops an idle connection fails the session right away.
    transport.onClosed((reason) => {
      if (this.stateValue === 'ready') this.fail(reason)
    })
  }

  /**
   * Run the connect handshake on an open transport. On failure the
   * transport is destroyed and the error is thrown.
   */
  static async open(
    transport: Transport,
    options: NormalizedOptions,
    connector?: Connector,
  ): Promise<Session> {
    const session = new Session(transport, options.packageCollection)
    const timeout =
      options.connectTimeout > 0 ? AbortSignal.timeout(options.connectTimeout) : undefined
    const signals = [options.signal, timeout].filter((s): s is AbortSignal => s !== undefined)
    const signal = signals.length > 0 ? AbortSignal.any(signals) : undefined
    try {
      session.profile = await handshake(
        (commands) => session.exchange(commands, signal),
        options,
        (message) => transport.traceEvent?.(message),
      )
    } catch (err) {
      const error = handshakeError(err, options, signal, timeout)
      session.fail(error)
      throw error
    }
    if (transport.closed) {
      const error = new Db2ConnectionError('CLOSED_BY_SERVER', 'server closed the connection')
      session.fail(error)
      throw error
    }
    // Db2 for z/OS sends no RDBINTTKN: there a cancel can only drop the connection.
    if (connector && session.server.interruptToken?.length) {
      const { applicationName } = options
      session.interruptServer = (signal) =>
        sendInterrupt(connector, session.server, { applicationName }, signal)
    }
    // The package set depends on the platform, known only now.
    const { packageCollection, largePackages } = options
    session.sectionPool = new SectionPool(
      packagesFor(session.server.product, packageCollection, largePackages),
    )
    session.autocommit = options.autocommit
    session.serverMessages = options.serverMessages
    session.isolation = options.isolation
    session.types = options.types
    session.stateValue = 'ready'
    return session
  }

  /** Look up the server's text for SQL errors (ConnectOptions.serverMessages). */
  serverMessages = false

  /** Commit after every statement; see TransactionState.autocommit. */
  get autocommit(): boolean {
    return this.transaction.autocommit
  }

  set autocommit(on: boolean) {
    this.transaction.autocommit = on
  }

  /** Isolation of statements sent from now on (the package they run in). Default CS. */
  /** Package sections for statements and cursors on this connection. */
  get sections(): SectionPool {
    return this.sectionPool
  }

  get isolation(): IsolationLevel {
    return this.sections.isolation
  }

  set isolation(level: IsolationLevel) {
    this.sections.isolation = level
  }

  get state(): SessionState {
    return this.stateValue === 'ready' && this.pending > 0 ? 'busy' : this.stateValue
  }

  /** What the server said about itself while connecting. */
  get server(): ServerProfile {
    if (!this.profile) throw new Db2Error('the session has not connected yet')
    return this.profile
  }

  /** Codecs and names SQL commands use on this session. */
  get sql(): SqlContext {
    this.sqlValue ??= sqlContext(this.server)
    return this.sqlValue
  }

  /**
   * Call `listener` once, asynchronously, when the session closes or fails,
   * with the error if it failed. Returns a function that removes it.
   */
  onClose(listener: (error?: Error) => void): () => void {
    if (this.stateValue === 'closed' || this.stateValue === 'failed') {
      const failure = this.failure
      queueMicrotask(() => listener(failure))
      return () => {}
    }
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  /**
   * Send one request chain and collect its replies. Requests run one at a
   * time in call order. Rejects with Db2ConnectionError if the session is
   * closed or the connection breaks.
   */
  request(entries: readonly ChainEntry[], options: RequestOptions = {}): Promise<ReplyCollector> {
    const { signal } = options
    this.pending++
    let settled = false
    let rejectEarly: (reason: unknown) => void = () => {}
    const early = new Promise<never>((_, reject) => (rejectEarly = reject))
    const onAbort = () => rejectEarly(signal!.reason)
    signal?.addEventListener('abort', onAbort, { once: true })
    const run = async () => {
      signal?.removeEventListener('abort', onAbort)
      if (settled) return undefined
      signal?.throwIfAborted()
      this.checkOpen()
      return await this.send(entries, signal)
    }
    const queued = this.tail.then(run, run)
    this.tail = queued.catch(() => {})
    const result = Promise.race([queued, early]) as Promise<ReplyCollector>
    void result.then(
      () => (settled = true),
      () => (settled = true),
    )
    void queued.then(
      () => this.pending--,
      () => this.pending--,
    )
    if (signal?.aborted) onAbort()
    return result
  }

  /**
   * Interrupt the request in flight, if any, as if its signal had aborted.
   * Queued requests are not touched. Returns false when nothing was running.
   */
  cancel(reason: Error = new Db2CancelledError('the request was cancelled')): boolean {
    if (!this.inFlight || this.stateValue !== 'ready') return false
    this.inFlight.abort(reason)
    return true
  }

  /** Resolves once every request queued so far has finished, whatever its outcome. */
  whenIdle(): Promise<void> {
    return this.tail.then(() => {})
  }

  /**
   * Close the connection once queued requests have finished, or after
   * `timeout` ms drop it. Safe to call more than once.
   */
  async close(options: CloseOptions = {}): Promise<void> {
    if (this.stateValue === 'closed' || this.stateValue === 'failed') return
    const timeout = options.timeout ?? DEFAULT_CLOSE_TIMEOUT
    const pending = this.tail
    const closing = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const expired = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeout)
      })
      const timedOut = await Promise.race([pending.then(() => false), expired])
      clearTimeout(timer)
      if (this.stateValue === 'failed' || this.stateValue === 'closed') return
      if (timedOut) {
        this.fail(new Db2ConnectionError('CLOSED', `close() timed out after ${timeout} ms`))
        return
      }
      this.stateValue = 'closed'
      await this.transport.close()
      this.notifyClose()
    })()
    this.tail = closing.catch(() => {})
    await closing
  }

  /** Drop the connection now. Requests in flight or queued reject with `error`. */
  destroy(error?: Error): void {
    if (this.stateValue === 'closed' || this.stateValue === 'failed') return
    this.fail(error ?? new Db2ConnectionError('CLOSED', 'the session was destroyed'))
  }

  /** Commands as RQSDSSs in one chain; the reply objects for each, in order. */
  private async exchange(commands: Buffer[], signal?: AbortSignal): Promise<DdmObject[][]> {
    const entries = commands.map((payload) => ({ type: DssType.REQUEST, payload }))
    const { collector } = await this.sendChain(entries, signal)
    return replyGroups(collector)
  }

  private async send(
    entries: readonly ChainEntry[],
    signal?: AbortSignal,
  ): Promise<ReplyCollector> {
    return (await this.sendChain(entries, signal)).collector
  }

  private async sendChain(entries: readonly ChainEntry[], signal?: AbortSignal) {
    // Checked before anything is written, so a bad chain leaves the session usable.
    const chain = buildRequestChain(entries, this.nextId)
    if (chain.expectedReplies.length === 0) {
      zero(chain.parts)
      throw new RangeError('a request chain needs at least one command that expects a reply')
    }
    const last = chain.correlationIds.at(-1)!
    this.nextId = last >= MAX_CORRELATION_ID ? 1 : last + 1
    // cancel() works from here on, also while a long request is still being written.
    const local = new AbortController()
    this.inFlight = local
    try {
      try {
        for (const part of chain.parts) {
          if (Buffer.isBuffer(part)) await this.transport.write(part)
          else await this.transport.writeStream(encodeStreamedDss(part))
        }
      } finally {
        // Requests can hold credentials (SECCHK): don't leave them in memory.
        zero(chain.parts)
      }
      const cancel = signal ? AbortSignal.any([signal, local.signal]) : local.signal
      const collector = await this.collect(chain.expectedReplies, cancel)
      this.transaction.observe(collector)
      return { chain, collector }
    } catch (err) {
      // The position in the reply stream is unknown: the conversation is over.
      this.fail(err instanceof Error ? err : new Db2Error(String(err)))
      throw err
    } finally {
      if (this.inFlight === local) this.inFlight = undefined
    }
  }

  /**
   * Read a request's replies; an abort (the caller's signal or cancel())
   * interrupts the request on the server. See readCancellable().
   */
  private collect(expected: readonly number[], cancel: AbortSignal) {
    return readCancellable({
      readFrame: (giveUp) => this.transport.readFrame({ signal: giveUp }),
      expected,
      signal: cancel,
      interrupt: this.stateValue === 'ready' ? this.interruptServer : undefined,
      grace: this.cancelGrace,
      // The interrupt's fate is unknown: it could still stop the next request.
      unsafe: (error) => this.fail(error),
    })
  }

  private checkOpen() {
    if (this.stateValue === 'failed') {
      throw new Db2ConnectionError('CLOSED', 'the session failed and cannot be used', {
        cause: this.failure,
      })
    }
    if (this.stateValue === 'closed')
      throw new Db2ConnectionError('CLOSED', 'the session is closed')
  }

  private fail(error: Error) {
    if (this.stateValue === 'failed' || this.stateValue === 'closed') return
    this.stateValue = 'failed'
    this.failure = error
    this.transport.destroy(error)
    this.notifyClose()
  }

  /** Listeners run later, each on its own, so one that throws cannot hide the session's error. */
  private notifyClose() {
    const failure = this.failure
    for (const listener of this.closeListeners) queueMicrotask(() => listener(failure))
    this.closeListeners.clear()
  }
}

function zero(parts: readonly unknown[]) {
  for (const part of parts) if (Buffer.isBuffer(part)) part.fill(0)
}

function handshakeError(
  err: unknown,
  options: NormalizedOptions,
  signal: AbortSignal | undefined,
  timeout: AbortSignal | undefined,
): Error {
  if (signal?.aborted) {
    const where = `${options.host}:${options.port}`
    return timeout?.aborted
      ? new Db2ConnectionError(
          'CONNECT_TIMEOUT',
          `connecting to ${where} timed out after ${options.connectTimeout} ms`,
          { cause: err },
        )
      : new Db2ConnectionError('CONNECT_ABORTED', `connecting to ${where} was aborted`, {
          cause: err,
        })
  }
  return err instanceof Error ? err : new Db2Error(String(err))
}
