import { Readable } from 'node:stream'
import type { ColumnDescriptor } from '../protocol/sql'
import type { Cursor, ResultRow } from '../statement'

export interface StreamOptions {
  /**
   * Rows the stream buffers before it stops fetching (the Readable's
   * `highWaterMark`). A whole query block is always taken in, so the
   * buffer can hold up to one block more. Default 16.
   */
  highWaterMark?: number
  /**
   * Aborting destroys the stream. A fetch already sent is aborted too,
   * which closes the connection (see `RequestOptions.signal`).
   */
  signal?: AbortSignal
}

/**
 * Rows of a query as a Node `Readable` in object mode. The query is opened
 * on the first read (by `for await`, `pipe()` or a `'data'` listener), so a
 * stream that is never read sends nothing and cannot fail unobserved. Rows
 * are fetched one query block at a time, only when the reader wants more.
 * Destroying the stream (leaving a `for await` loop early does that) closes
 * the cursor on the server. `columns` is set, and `'columns'` emitted, once
 * the query is open, before the first row.
 */
export class RowStream<T extends ResultRow = ResultRow> extends Readable {
  /** Result columns, once the query is open. */
  columns: ColumnDescriptor[] | undefined
  #cursor: Cursor<T> | undefined
  #opening: Promise<Cursor<T>> | undefined
  #failure: Error | undefined
  readonly #signal: AbortSignal | undefined

  /** @internal Use `connection.stream()`. */
  constructor(
    private readonly open: () => Promise<Cursor<T>>,
    options: StreamOptions = {},
  ) {
    super({ objectMode: true, highWaterMark: options.highWaterMark ?? 16, signal: options.signal })
    this.#signal = options.signal
  }

  /** Warnings the query reported so far (positive SQLCODEs). */
  get warnings() {
    return this.#cursor?.warnings ?? []
  }

  override _read(): void {
    // Node calls _read again only after a push; should two pulls overlap,
    // the cursor serialises them, so rows still come in order.
    this.pull().catch((err: unknown) => this.fail(err as Error))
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

  private async pull(): Promise<void> {
    const cursor = this.#cursor ?? (await this.openCursor())
    if (this.destroyed) return
    const rows = await cursor.nextRows({ signal: this.#signal })
    if (this.destroyed) return
    if (rows.length === 0) {
      this.push(null)
      return
    }
    for (const row of rows) this.push(row)
  }

  private openCursor(): Promise<Cursor<T>> {
    this.#opening ??= this.open().then((cursor) => {
      this.#cursor = cursor
      if (!this.destroyed) {
        this.columns = cursor.columns
        this.emit('columns', cursor.columns)
      }
      return cursor
    })
    return this.#opening
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    // An open still in flight is waited for, so its cursor is closed too.
    const cursor = this.#opening?.catch(() => undefined) ?? Promise.resolve(undefined)
    cursor
      .then((c) => c?.close())
      .then(
        () => callback(error),
        (closeError: unknown) => callback(error ?? (closeError as Error)),
      )
  }
}
