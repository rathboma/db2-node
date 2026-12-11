import { Readable } from 'node:stream'
import type { ColumnDescriptor } from '../protocol/sql'
import type { Cursor, ResultRow, SqlWarning } from '../statement'

type Listener = Parameters<Readable['on']>[1]

/**
 * Rows of a query as a Node `Readable` in object mode; `connection.stream()`
 * makes one. The query is opened on the first read (by `for await`,
 * `pipe()` or a `'data'` listener), so a stream that is never read sends
 * nothing and cannot fail unobserved. Each read takes one query block of
 * rows from the cursor, so `blockSize` bounds the memory used, and the
 * next block is only fetched when the reader wants more. Destroying the
 * stream (leaving a `for await` loop early does that) closes the cursor on
 * the server; the loop ends once it is closed. `columns` is set, and
 * `'columns'` emitted, once the query is open, before the first row.
 */
export class RowStream<T = ResultRow> extends Readable {
  #columns: ColumnDescriptor[] | undefined
  #cursor: Cursor<T> | undefined
  #opening: Promise<Cursor<T>> | undefined
  #failure: Error | undefined
  readonly #open: () => Promise<Cursor<T>>
  readonly #signal: AbortSignal | undefined

  /**
   * @internal Use `connection.stream()`. With `lobStreams` rows carry LOB
   * streams, which die when the cursor fetches again, so a block is only
   * fetched once every row before it has been taken (no read-ahead).
   */
  constructor(open: () => Promise<Cursor<T>>, signal?: AbortSignal, lobStreams = false) {
    // Aborting destroys the stream; a fetch in flight is cancelled too.
    super({ objectMode: true, signal, ...(lobStreams ? { highWaterMark: 0 } : {}) })
    this.#open = open
    this.#signal = signal
  }

  /** Result columns, once the query is open. */
  get columns(): ColumnDescriptor[] | undefined {
    return this.#columns
  }

  /** Warnings the query reported so far (positive SQLCODEs). */
  get warnings(): readonly SqlWarning[] {
    return this.#cursor?.warnings ?? []
  }

  /** `'data'` gets rows; `'columns'` gets the result columns, before the first row. */
  override on(event: 'data', listener: (row: T) => void): this
  override on(event: 'columns', listener: (columns: ColumnDescriptor[]) => void): this
  override on(event: string | symbol, listener: (...args: any[]) => void): this // eslint-disable-line @typescript-eslint/no-explicit-any -- Readable's own signature
  override on(event: string | symbol, listener: (...args: never[]) => void): this {
    return super.on(event, listener as Listener)
  }

  override once(event: 'data', listener: (row: T) => void): this
  override once(event: 'columns', listener: (columns: ColumnDescriptor[]) => void): this
  override once(event: string | symbol, listener: (...args: any[]) => void): this // eslint-disable-line @typescript-eslint/no-explicit-any -- Readable's own signature
  override once(event: string | symbol, listener: (...args: never[]) => void): this {
    return super.once(event, listener as Listener)
  }

  /** @internal */
  override _read(): void {
    // Node calls _read again only after a push; should two pulls overlap,
    // the cursor serialises them, so rows still come in order.
    this.pull().catch((err: unknown) => this.fail(err as Error))
  }

  private async pull(): Promise<void> {
    const cursor = await this.openCursor()
    if (this.destroyed) return
    if (this.#columns === undefined) {
      this.#columns = cursor.columns
      this.emit('columns', cursor.columns)
    }
    const rows = await cursor.nextRows({ signal: this.#signal })
    if (this.destroyed) return
    if (rows.length === 0) {
      this.push(null)
      return
    }
    for (const row of rows) this.push(row)
  }

  private openCursor(): Promise<Cursor<T>> {
    this.#opening ??= this.#open().then((cursor) => (this.#cursor = cursor))
    return this.#opening
  }

  /**
   * Destroying drops buffered rows, so an error waits until the rows
   * fetched before it have been read: a failed fetch still delivers the
   * good rows first, as the cursor does.
   */
  private fail(error: Error) {
    if (this.readableLength === 0) this.destroy(error)
    else this.#failure ??= error
  }

  /** @internal */
  override read(size?: number): T | null {
    const row = super.read(size) as T | null
    const failure = this.#failure
    if (failure && this.readableLength === 0) {
      this.#failure = undefined
      process.nextTick(() => this.destroy(failure))
    }
    return row
  }

  /** Iterate the rows; leaving the loop resolves once the cursor is closed. */
  override async *[Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    try {
      yield* super[Symbol.asyncIterator]() as AsyncIterable<T>
    } finally {
      if (!this.closed) await new Promise((resolve) => this.once('close', resolve))
    }
  }

  /** @internal */
  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    // An open still in flight is waited for, so its cursor is closed too.
    const opened = this.#opening?.catch(() => undefined) ?? Promise.resolve(undefined)
    opened
      // Destroying the rows ends their LOB streams too.
      .then(() => this.#cursor?.close({ force: true }))
      .then(
        () => callback(error),
        (closeError: unknown) => callback(error ?? (closeError as Error)),
      )
  }
}
