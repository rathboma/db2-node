import { Readable } from 'node:stream'
import { Db2Error } from '../errors'

/** The next piece of a LOB value, or null after the last. */
export type LobPull = () => Promise<Buffer | string | null>

/**
 * A LOB or XML value as a Node `Readable`: `Buffer` chunks for BLOB and
 * binary data, string chunks for character data. Cursors opened with
 * `lobs: 'stream'` give one per non-null LOB cell. A large value is read
 * from the server a chunk at a time as the stream is read, which the
 * cursor allows until it fetches more rows: see docs/usage.md.
 */
export class LobStream extends Readable {
  /** The value's length as the server reported it (bytes; characters for DBCLOB), when known. */
  readonly length: number | undefined
  /** @internal The session whose cursor reads it, for streams read by reference. */
  owner: object | undefined
  readonly #pull: LobPull
  #reading = false
  #pending: Promise<unknown> | undefined
  #expired: Error | undefined
  #finished = false
  readonly #fetched: Promise<void>
  #settle!: () => void

  /** @internal Cursors make these. */
  constructor(length: number | undefined, text: boolean, pull: LobPull) {
    super(text ? { encoding: 'utf8' } : {})
    this.length = length
    this.#pull = pull
    this.#fetched = new Promise((resolve) => (this.#settle = resolve))
  }

  /** @internal A stream over a value already in memory. */
  static of(value: Buffer | string): LobStream {
    let sent = false
    const length = typeof value === 'string' ? undefined : value.length
    const stream = new LobStream(length, typeof value === 'string', () => {
      const chunk = sent ? null : value
      sent = true
      return Promise.resolve(chunk)
    })
    stream.#done()
    return stream
  }

  /**
   * @internal True once a reader has asked for data (a `'data'` or
   * `'readable'` listener, `pipe()`, `read()` or `for await`).
   */
  get claimed(): boolean {
    return (
      this.#reading ||
      this.readableFlowing === true ||
      this.listenerCount('data') > 0 ||
      this.listenerCount('readable') > 0
    )
  }

  /** @internal True once nothing more will be fetched. */
  get finished(): boolean {
    return this.#finished
  }

  /** @internal Resolves once nothing more will be fetched: the value was read, or the stream destroyed. */
  get fetched(): Promise<void> {
    return this.#fetched
  }

  /** @internal The cursor moved on: a later read fails with `error`. */
  expire(error: Error): void {
    if (this.#finished) return
    this.#expired = error
    this.#done()
  }

  /** @internal */
  override _read(): void {
    this.#reading = true
    if (this.#expired) {
      this.destroy(this.#expired)
      return
    }
    const pending = this.#pull().then(
      (chunk) => {
        if (this.destroyed) return
        if (chunk === null) this.#done()
        this.push(chunk)
      },
      (err: unknown) => this.destroy(err instanceof Error ? err : new Db2Error(String(err))),
    )
    this.#pending = pending
  }

  /** @internal A read in flight finishes before the cursor may move on. */
  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    void (this.#pending ?? Promise.resolve()).finally(() => this.#done())
    callback(error)
  }

  #done() {
    this.#finished = true
    this.#settle()
  }
}
