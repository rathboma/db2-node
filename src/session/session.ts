import { Db2ConnectionError, Db2Error } from '../errors'
import { buildRequestChain, collectReplies, DssType } from '../protocol/dss'
import type { ChainEntry, Dss, ReplyCollector } from '../protocol/dss'
import { readDdmObjects } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import type { Transport } from '../transport'
import { handshake } from './handshake'
import type { NormalizedOptions } from './options'
import type { ServerProfile } from './server-profile'

/**
 * `connecting`: handshake in progress. `ready`: idle. `busy`: a request chain
 * is in flight. `closed`: closed by the caller. `failed`: the connection broke
 * or the conversation lost its place, so nothing more can be sent.
 */
export type SessionState = 'connecting' | 'ready' | 'busy' | 'closed' | 'failed'

export interface RequestOptions {
  /** Abort the request. Aborting after it was sent fails the session: the reply can no longer be matched. */
  signal?: AbortSignal
}

const MAX_CORRELATION_ID = 0xffff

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
  private readonly closeListeners: Array<(error?: Error) => void> = []

  private constructor(private readonly transport: Transport) {}

  /**
   * Run the connect handshake on an open transport. On failure the
   * transport is destroyed and the error is thrown.
   */
  static async open(transport: Transport, options: NormalizedOptions): Promise<Session> {
    const session = new Session(transport)
    const timeout =
      options.connectTimeout > 0 ? AbortSignal.timeout(options.connectTimeout) : undefined
    const signals = [options.signal, timeout].filter((s): s is AbortSignal => s !== undefined)
    const signal = signals.length > 0 ? AbortSignal.any(signals) : undefined
    try {
      session.profile = await handshake((commands) => session.exchange(commands, signal), options)
    } catch (err) {
      const error = handshakeError(err, options, signal, timeout)
      session.fail(error)
      throw error
    }
    session.stateValue = 'ready'
    return session
  }

  get state(): SessionState {
    return this.stateValue === 'ready' && this.pending > 0 ? 'busy' : this.stateValue
  }

  /** What the server said about itself while connecting. */
  get server(): ServerProfile {
    if (!this.profile) throw new Db2Error('the session has not connected yet')
    return this.profile
  }

  /** Call `listener` once when the session closes or fails, with the error if it failed. */
  onClose(listener: (error?: Error) => void): void {
    if (this.stateValue === 'closed' || this.stateValue === 'failed') listener(this.failure)
    else this.closeListeners.push(listener)
  }

  /**
   * Send one request chain and collect its replies. Requests run one at a
   * time in call order. Rejects with Db2ConnectionError if the session is
   * closed or the connection breaks.
   */
  request(entries: readonly ChainEntry[], options: RequestOptions = {}): Promise<ReplyCollector> {
    const run = async () => {
      try {
        options.signal?.throwIfAborted()
        this.checkOpen()
        return await this.send(entries, options.signal)
      } finally {
        this.pending--
      }
    }
    this.pending++
    const result = this.tail.then(run, run)
    this.tail = result.catch(() => {})
    return result
  }

  /**
   * Close the connection after requests already queued have finished. Safe
   * to call more than once.
   */
  async close(): Promise<void> {
    if (this.stateValue === 'closed' || this.stateValue === 'failed') return
    const pending = this.tail
    const closing = (async () => {
      await pending
      if (this.stateValue === 'failed') return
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
    const { chain, collector } = await this.sendChain(entries, signal)
    const objects = (dss: readonly Dss[]) => dss.flatMap((d) => readDdmObjects(d.payload))
    const groups = chain.correlationIds.map((id) => objects(collector.repliesFor(id)))
    // Replies the server could not tie to a request (correlation id 0) explain
    // why the first unanswered request failed.
    const stray = objects(collector.unattributed)
    if (stray.length > 0) (groups.find((g) => g.length === 0) ?? groups[0]!).push(...stray)
    return groups
  }

  private async send(
    entries: readonly ChainEntry[],
    signal?: AbortSignal,
  ): Promise<ReplyCollector> {
    return (await this.sendChain(entries, signal)).collector
  }

  private async sendChain(entries: readonly ChainEntry[], signal?: AbortSignal) {
    const chain = buildRequestChain(entries, this.nextId)
    const last = chain.correlationIds.at(-1)!
    this.nextId = last >= MAX_CORRELATION_ID ? 1 : last + 1
    try {
      try {
        await this.transport.write(chain.bytes)
      } finally {
        // Requests can hold credentials (SECCHK): don't leave them in memory.
        chain.bytes.fill(0)
      }
      const collector = await collectReplies(
        () => this.transport.readFrame({ signal }),
        chain.expectedReplies,
      )
      return { chain, collector }
    } catch (err) {
      // The position in the reply stream is unknown: the conversation is over.
      this.fail(err instanceof Error ? err : new Db2Error(String(err)))
      throw err
    }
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

  private notifyClose() {
    const listeners = this.closeListeners.splice(0)
    for (const listener of listeners) listener(this.failure)
  }
}

function handshakeError(
  err: unknown,
  options: NormalizedOptions,
  signal: AbortSignal | undefined,
  timeout: AbortSignal | undefined,
): Error {
  if (signal?.aborted && err === signal.reason) {
    return timeout?.aborted
      ? new Db2ConnectionError(
          'CONNECT_TIMEOUT',
          `connecting to ${options.host}:${options.port} timed out after ${options.connectTimeout} ms`,
          { cause: err },
        )
      : new Db2ConnectionError(
          'CONNECT_ABORTED',
          `connecting to ${options.host}:${options.port} was aborted`,
          {
            cause: err,
          },
        )
  }
  return err instanceof Error ? err : new Db2Error(String(err))
}
