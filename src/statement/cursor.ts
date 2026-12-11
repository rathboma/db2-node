import { Db2Error, Db2SqlError } from '../errors'
import { CP } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import {
  UowDisposition,
  buildClsqry,
  buildCntqry,
  buildGetnxtchk,
  parseLobChunk,
  parseOpnqryrm,
  replyFailure,
  sqlError,
} from '../protocol/commands'
import type { BlockOptions, SectionTarget } from '../protocol/commands'
import { parseRowDescriptor } from '../protocol/fdoca'
import type { LobReference } from '../protocol/fdoca'
import { RowDecoder, parseSqlcard } from '../protocol/sql'
import { typeOptions } from '../types'
import type { ColumnDescriptor, Row, SqlCa } from '../protocol/sql'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'
import { blockOptions } from './options'
import type { QueryOptions } from './options'
import { warningsOf } from './result'
import type { SqlWarning } from './result'
import { rowShaper } from './rows'
import type { ResultRow } from './rows'
import { checkEndUnitOfWork, commitEntry } from './unit-of-work'
import { BlockLobs, lobExpired } from './lobs'

/** SQLCODE +100: no more rows. */
const NOT_FOUND = 100

/** Replies after which the cursor is no longer open on the server. */
const QUERY_ENDS = new Set<number>([CP.ENDQRYRM, CP.ABNUOWRM, CP.QRYNOPRM])

/**
 * An open query: rows are fetched one query block at a time, when the rows
 * already fetched have been read, so memory stays bounded by the block size.
 * Iterate it with `for await`, or call `next()`; leaving a loop early, or
 * `close()`, closes the cursor on the server. Calls are serialised, so
 * overlapping `next()` calls get rows in order. The cursor's package
 * section is given back once the cursor is closed on the server (or the
 * session is gone).
 */
export class Cursor<T = ResultRow> implements AsyncIterable<T> {
  /** Warnings from opening and fetching (positive SQLCODEs). */
  readonly warnings: SqlWarning[] = []
  private readonly shape: (row: Row) => T
  private readonly blocks: BlockOptions
  private readonly lobs: BlockLobs
  private decoder: RowDecoder | undefined
  private rows: Row[] = []
  private index = 0
  private instance = 0n
  private opened = false
  /** The server has sent its last row. */
  private ended = false
  /** The cursor is open on the server (not closed implicitly or by CLSQRY). */
  private serverOpen = true
  /** CNTQRY ran under autocommit since the open was committed: commit when closing. */
  private uncommittedFetch = false
  /** A row error, thrown once the rows before it have been read. */
  private pendingError: Db2SqlError | undefined
  private closed = false
  private queue: Promise<unknown> = Promise.resolve()

  private constructor(
    private readonly session: Session,
    private readonly target: SectionTarget,
    readonly columns: ColumnDescriptor[],
    private readonly options: QueryOptions,
    private readonly onClose: () => void,
    /** False for a CALL's result sets: the caller commits once all are closed. */
    private readonly commits: boolean,
  ) {
    this.shape = rowShaper(columns, options.rowMode) as (row: Row) => T
    this.blocks = blockOptions(options)
    this.lobs = new BlockLobs(
      (...args) => this.readChunk(...args),
      options.lobs ?? 'buffer',
      session.sql.rows.ccsids,
      session,
    )
    session.openStatements.add(this)
  }

  /**
   * A cursor from the replies to OPNQRY. If the open failed, the cursor is
   * closed on the server if it got opened, `onClose` runs, and the error is
   * thrown. With `commits` false the cursor never commits under autocommit.
   */
  static async fromOpenReplies(
    session: Session,
    target: SectionTarget,
    columns: ColumnDescriptor[],
    replies: readonly DdmObject[],
    options: QueryOptions,
    onClose: () => void,
    commits = true,
  ): Promise<Cursor> {
    const cursor = new Cursor(session, target, columns, options, onClose, commits)
    try {
      cursor.absorb(replies, 'opening the query')
      await cursor.lobs.fill(cursor.rows, cursor.decoder?.layout.fields)
      if (cursor.rows.length === 0 && cursor.pendingError) throw cursor.pendingError
    } catch (err) {
      await cursor.close().catch(() => {})
      throw err
    }
    return cursor
  }

  /** True once every row has been read or the cursor was closed. */
  get done(): boolean {
    const finished = this.ended || this.pendingError !== undefined
    return this.closed || (finished && this.index >= this.rows.length)
  }

  /** The next row, or undefined after the last one (the cursor is then closed). */
  next(options: RequestOptions = {}): Promise<T | undefined> {
    return this.serial(() => this.nextRow(options))
  }

  /**
   * The rows already fetched, or the next block's rows; an empty array
   * after the last row. Lets a caller take rows a block at a time.
   */
  nextRows(options: RequestOptions = {}): Promise<T[]> {
    return this.serial(async () => {
      if (this.index >= this.rows.length) {
        const first = await this.nextRow(options)
        if (first === undefined) return []
        return [first, ...this.drain()]
      }
      return this.drain()
    })
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: async (): Promise<IteratorResult<T>> => {
        try {
          const row = await this.next(this.options)
          return row === undefined ? { done: true, value: undefined } : { done: false, value: row }
        } catch (err) {
          await this.close().catch(() => {})
          throw err
        }
      },
      return: async (): Promise<IteratorResult<T>> => {
        await this.close()
        return { done: true, value: undefined }
      },
    }
  }

  /**
   * Close the cursor: CLSQRY if it is still open on the server (plus RDBCMM
   * under autocommit), or just RDBCMM if fetches ran since the last commit.
   * Safe to call twice. No abort signal is used, so the server cursor is
   * never left open behind a released section. LOB streams being read are
   * waited for first; `force` destroys them at once (a stalled one would
   * otherwise hold up a fetch, and so the queue).
   */
  close(options: { force?: boolean } = {}): Promise<void> {
    if (options.force) this.lobs.abort()
    return this.serial(() => this.closeNow(options.force))
  }

  /** One chunk of a LOB of the current block (GETNXTCHK). */
  private async readChunk(ref: LobReference, generation: number, maxBytes: number, first: boolean) {
    if (generation !== this.lobs.generation || !this.serverOpen || this.closed) throw lobExpired()
    const request = { instance: this.instance, reference: ref.reference, maxBytes, first }
    const payload = buildGetnxtchk(this.target, request)
    const [replies] = replyGroups(await this.session.request([{ type: DssType.REQUEST, payload }]))
    this.noteEnd(replies!)
    this.checkReplies(replies!, 'reading a LOB')
    return parseLobChunk(replies!, ref.field.nullable)
  }

  /** Autocommit applies to this cursor's fetches and close. */
  private get autocommit(): boolean {
    return this.commits && this.session.autocommit
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => {})
    return result
  }

  private async nextRow(options: RequestOptions): Promise<T | undefined> {
    while (this.index >= this.rows.length) {
      if (this.closed) return undefined
      if (this.pendingError) {
        const err = this.pendingError
        await this.closeNow().catch(() => {})
        throw err
      }
      if (this.ended) {
        await this.closeNow()
        return undefined
      }
      await this.fetch(options)
    }
    const row = this.rows[this.index]!
    this.rows[this.index++] = undefined as unknown as Row
    return this.shape(row)
  }

  private drain(): T[] {
    const out = this.rows.slice(this.index).map(this.shape)
    this.rows = []
    this.index = 0
    return out
  }

  private async fetch(options: RequestOptions) {
    try {
      // The server drops the current block's LOB references with CNTQRY.
      await this.lobs.settle()
      const payload = buildCntqry(this.target, this.instance, this.blocks)
      if (this.autocommit) this.uncommittedFetch = true
      const [replies] = replyGroups(
        await this.session.request([{ type: DssType.REQUEST, payload }], options),
      )
      this.absorb(replies!, 'fetching rows')
      await this.lobs.fill(this.rows, this.decoder?.layout.fields)
    } catch (err) {
      await this.closeNow().catch(() => {})
      throw err
    }
  }

  private async closeNow(force = false): Promise<void> {
    if (this.closed) return
    await this.lobs.settle(force)
    this.closed = true
    this.rows = []
    this.index = 0
    const alive = this.session.state !== 'failed' && this.session.state !== 'closed'
    try {
      if (alive && this.opened && this.serverOpen) await this.closeOnServer()
      else if (alive && this.uncommittedFetch && this.autocommit) await this.commit()
    } finally {
      this.session.openStatements.delete(this)
      this.onClose()
    }
  }

  private async closeOnServer() {
    const autocommit = this.autocommit
    const entries: ChainEntry[] = [
      { type: DssType.REQUEST, payload: buildClsqry(this.target, this.instance) },
    ]
    if (autocommit) entries.push(commitEntry())
    const groups = replyGroups(await this.session.request(entries))
    this.serverOpen = false
    const replies = groups[0]!
    let failure: unknown
    // QRYNOPRM: the server had closed it already.
    if (!replies.some((o) => o.codePoint === CP.QRYNOPRM)) {
      try {
        this.checkReplies(replies, 'closing the query')
      } catch (err) {
        failure = err
      }
    }
    if (autocommit) {
      try {
        checkEndUnitOfWork(this.session, groups[1]!, 'committing', UowDisposition.COMMITTED)
      } catch (err) {
        failure ??= err
      }
    }
    if (failure !== undefined) throw failure
  }

  private async commit() {
    const [replies] = replyGroups(await this.session.request([commitEntry()]))
    checkEndUnitOfWork(this.session, replies!, 'committing', UowDisposition.COMMITTED)
  }

  /** Throw a failing reply message or a negative SQLCARD. */
  private checkReplies(replies: readonly DdmObject[], context: string) {
    const failure = replyFailure(replies, { ...this.session.sql.reply, context })
    if (failure) throw failure
    for (const o of replies) {
      if (o.codePoint !== CP.SQLCARD) continue
      const sqlca = parseSqlcard(o.data, this.session.sql.reply.sqlcard)
      if (sqlca && sqlca.sqlcode < 0) throw sqlError(sqlca)
    }
  }

  /** A reply that ends the query on the server: no more rows, nor LOB chunks. */
  private noteEnd(replies: readonly DdmObject[]) {
    if (!replies.some((o) => QUERY_ENDS.has(o.codePoint))) return
    this.ended = true
    this.serverOpen = false
  }

  /** Take in the replies to OPNQRY or CNTQRY: descriptor, rows, LOBs, end of data. */
  private absorb(replies: readonly DdmObject[], context: string) {
    if (replies.some((o) => o.codePoint === CP.OPNQRYRM)) this.opened = true
    this.noteEnd(replies)
    const failure = replyFailure(replies, { ...this.session.sql.reply, context })
    // A fetch that fails ends the query with ENDQRYRM (SVRCOD 8) and its SQLCA,
    // after the rows that were fine: those are read first.
    const endedWithError = failure instanceof Db2SqlError && failure.reply === 'ENDQRYRM'
    if (failure && !endedWithError) throw failure
    if (endedWithError) this.pendingError ??= failure
    this.rows = []
    this.index = 0
    const descriptor = replies.filter((o) => o.codePoint === CP.QRYDSC).map((o) => o.data)
    if (descriptor.length > 0) this.decoder = this.makeDecoder(descriptor)
    let afterEnd = false
    for (const obj of replies) {
      if (this.pendingError && !endedWithError) break
      switch (obj.codePoint) {
        case CP.OPNQRYRM:
          this.instance = parseOpnqryrm(obj).instance
          break
        case CP.QRYDTA:
          for (const { sqlca } of this.requireDecoder().pushQrydta(obj.data)) this.rowSqlca(sqlca)
          break
        case CP.EXTDTA:
          this.requireDecoder().pushExtdta(obj.data)
          break
        case CP.ENDQRYRM:
          afterEnd = true
          break
        case CP.SQLCARD:
          this.statementSqlca(parseSqlcard(obj.data, this.session.sql.reply.sqlcard), afterEnd)
          break
      }
    }
    if (this.decoder) {
      this.rows = this.decoder.takeRows()
      if (this.ended && !this.pendingError) this.decoder.finish()
    } else if (!this.ended) {
      throw new Db2Error(`${context}: the server sent no query descriptor (QRYDSC)`)
    }
  }

  /** A row SQLCA: an error is kept until the rows before it are read. */
  private rowSqlca(sqlca: SqlCa) {
    if (sqlca.sqlcode < 0) this.pendingError ??= sqlError(sqlca)
    else if (sqlca.sqlcode === NOT_FOUND) this.ended = true
    else this.warnings.push(...warningsOf(sqlca))
  }

  /** The SQLCARD after OPNQRYRM (warnings) or after ENDQRYRM (+100 or a fetch error). */
  private statementSqlca(sqlca: SqlCa | undefined, afterEnd: boolean) {
    if (!sqlca) return
    if (sqlca.sqlcode < 0) this.pendingError ??= sqlError(sqlca)
    else if (!afterEnd || sqlca.sqlcode !== NOT_FOUND) this.warnings.push(...warningsOf(sqlca))
  }

  private makeDecoder(parts: Uint8Array[]): RowDecoder {
    // The server's representation: byte order, float format and CCSIDs.
    return new RowDecoder(parseRowDescriptor(parts), {
      ...this.session.sql.rows,
      types: typeOptions(this.session.types, this.options.types),
    })
  }

  private requireDecoder(): RowDecoder {
    if (!this.decoder) throw new Db2Error('the server sent rows before their descriptor (QRYDSC)')
    return this.decoder
  }
}
