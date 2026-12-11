import type { Duplex } from 'node:stream'
import { Db2ConnectionError, Db2ProtocolError } from '../errors'
import { createTracer } from '../trace'
import type { TraceOption, Tracer } from '../trace'
import { scanFrame } from './frame-scan'
import { DssFrameSplitter } from './frame-splitter'
import type { ReadFrameOptions, Transport } from './types'

export interface StreamTransportOptions {
  /** The connection's `trace` option. Unset follows `BETTER_DB2_TRACE`. */
  trace?: TraceOption
  /** Largest DSS accepted from the server, continuation segments included. */
  maxFrameBytes?: number
  /** Stop reading the socket while this many received bytes wait unread. Default 4 MiB. */
  highWaterMark?: number
  /** How long `close()` waits for the peer before dropping the socket. Default 2000 ms. */
  closeTimeout?: number
}

interface Waiter {
  resolve(frame: Buffer): void
  reject(error: Error): void
}

const DEFAULT_HIGH_WATER_MARK = 4 * 1024 * 1024

/**
 * Transport over any Node duplex stream: a net or TLS socket, or an
 * in-memory stream in tests. Cuts incoming bytes into whole DSS frames and
 * traces every frame sent and received.
 */
export class StreamTransport implements Transport {
  private readonly splitter: DssFrameSplitter
  private readonly tracer: Tracer
  private readonly highWaterMark: number
  private readonly closeTimeout: number
  private readonly frames: Buffer[] = []
  private queuedBytes = 0
  private readonly waiters: Waiter[] = []
  private failure: Error | undefined
  private closing: Promise<void> | undefined
  private readonly closedListeners: Array<(reason: Error) => void> = []

  constructor(
    private readonly stream: Duplex,
    options: StreamTransportOptions = {},
  ) {
    this.splitter = new DssFrameSplitter({ maxFrameBytes: options.maxFrameBytes })
    this.tracer = createTracer(options.trace)
    this.highWaterMark = options.highWaterMark ?? DEFAULT_HIGH_WATER_MARK
    this.closeTimeout = options.closeTimeout ?? 2000
    stream.on('data', (chunk: Buffer) => this.onData(chunk))
    stream.on('end', () => this.onEnd())
    stream.on('error', (err: Error) => this.onError(err))
    stream.on('close', () => this.onClose())
  }

  get closed(): boolean {
    return this.failure !== undefined
  }

  onClosed(listener: (reason: Error) => void): void {
    const failure = this.failure
    if (failure) queueMicrotask(() => listener(failure))
    else this.closedListeners.push(listener)
  }

  write(frames: Uint8Array): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    try {
      assertWholeFrames(frames)
    } catch (err) {
      return Promise.reject(err as Error)
    }
    this.tracer.bytes('send', frames)
    return this.send(frames)
  }

  async writeStream(segments: AsyncIterable<Uint8Array>): Promise<void> {
    if (this.failure) throw this.failure
    let total = 0
    for await (const segment of segments) {
      if (this.failure) throw this.failure
      if (total === 0) {
        const head = Buffer.from(segment.subarray(0, 12)).toString('hex')
        this.tracer.event(`send: streamed DSS ${head}...`)
      }
      total += segment.length
      await this.send(segment)
    }
    this.tracer.event(`send: streamed DSS done, ${total} bytes`)
  }

  private send(bytes: Uint8Array): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      this.stream.write(bytes, (err) => {
        if (err) reject(this.failure ?? socketError(err))
        else resolve()
      })
    })
  }

  /** Write a free-form line to the trace, such as a connect or handshake step. */
  traceEvent(message: string): void {
    this.tracer.event(message)
  }

  readFrame(options: ReadFrameOptions = {}): Promise<Buffer> {
    const { signal } = options
    if (signal?.aborted) return Promise.reject(abortReason(signal))
    const frame = this.frames.shift()
    if (frame) {
      this.queuedBytes -= frame.length
      if (this.stream.isPaused() && this.queuedBytes < this.highWaterMark) this.stream.resume()
      return Promise.resolve(frame)
    }
    if (this.failure) return Promise.reject(this.failure)
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const i = this.waiters.indexOf(waiter)
        if (i >= 0) this.waiters.splice(i, 1)
        reject(abortReason(signal!))
      }
      const settle = () => signal?.removeEventListener('abort', onAbort)
      const waiter: Waiter = {
        resolve: (f) => (settle(), resolve(f)),
        reject: (e) => (settle(), reject(e)),
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Buffer> {
    for (;;) {
      try {
        yield await this.readFrame()
      } catch (err) {
        // A clean close ends the iteration; anything else is an error.
        if (err instanceof Db2ConnectionError && isCleanEnd(err)) return
        throw err
      }
    }
  }

  close(): Promise<void> {
    if (this.closing) return this.closing
    this.fail(new Db2ConnectionError('CLOSED', 'connection closed'))
    this.discardUnread()
    this.tracer.event('close')
    this.closing = new Promise((resolve) => {
      if (this.stream.destroyed) return resolve()
      const timer = setTimeout(() => this.stream.destroy(), this.closeTimeout)
      timer.unref?.()
      this.stream.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      this.stream.end()
    })
    return this.closing
  }

  destroy(error?: Error): void {
    this.fail(error ?? new Db2ConnectionError('CLOSED', 'connection destroyed'))
    this.discardUnread()
    this.stream.destroy()
  }

  /**
   * After a local close, unread frames belong to nobody. Drop them and let
   * the stream flow, so a paused stream can still see the peer's end.
   */
  private discardUnread() {
    this.frames.length = 0
    this.queuedBytes = 0
    this.stream.resume()
  }

  private onData(chunk: Buffer) {
    // After a local close or a failure, incoming bytes are dropped. After the
    // server's end there are none.
    if (this.failure) return
    let frames: Buffer[]
    try {
      frames = this.splitter.push(chunk)
    } catch (err) {
      this.destroy(err as Error)
      return
    }
    for (const frame of frames) {
      this.tracer.bytes('recv', frame)
      const waiter = this.waiters.shift()
      if (waiter) waiter.resolve(frame)
      else {
        this.frames.push(frame)
        this.queuedBytes += frame.length
      }
    }
    if (this.queuedBytes >= this.highWaterMark) this.stream.pause()
  }

  private onEnd() {
    try {
      this.splitter.finish()
      this.fail(new Db2ConnectionError('CLOSED_BY_SERVER', 'server closed the connection'))
    } catch (err) {
      this.fail(err as Error)
    }
    // Half-open sockets are not used: finish our side too.
    this.stream.end()
  }

  private onError(err: Error) {
    this.fail(err instanceof Db2ProtocolError ? err : socketError(err))
  }

  private onClose() {
    this.fail(new Db2ConnectionError('CLOSED_BY_SERVER', 'connection closed'))
  }

  /** Record the first failure and reject everyone waiting. Later calls do nothing. */
  private fail(error: Error) {
    if (this.failure) return
    this.failure = error
    if (!(error instanceof Db2ConnectionError && error.code === 'CLOSED')) {
      this.tracer.event(`connection ended: ${error.message}`)
    }
    for (const waiter of this.waiters.splice(0)) waiter.reject(error)
    for (const listener of this.closedListeners.splice(0)) queueMicrotask(() => listener(error))
  }
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error ? reason : new Error('read aborted', { cause: reason })
}

function isCleanEnd(err: Db2ConnectionError): boolean {
  return err.code === 'CLOSED' || err.code === 'CLOSED_BY_SERVER'
}

function socketError(err: Error): Db2ConnectionError {
  const code = (err as NodeJS.ErrnoException).code
  return new Db2ConnectionError('SOCKET_ERROR', `socket error: ${err.message}`, {
    cause: err,
    syscallCode: code,
  })
}

/** Writes must be whole DSS frames so the trace can mask secrets in them. */
function assertWholeFrames(buf: Uint8Array) {
  let pos = 0
  while (pos < buf.length) {
    const length = scanFrame(buf, pos, buf.length)
    if (length === undefined) {
      throw new Db2ProtocolError('write() needs whole DSS frames; the last frame is cut off', {
        offset: pos,
      })
    }
    pos += length
  }
}
