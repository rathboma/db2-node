import { Db2Error } from '../errors'
import { CP } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import {
  buildClsqry,
  buildCntqry,
  parseOpnqryrm,
  replyFailure,
  sqlError,
} from '../protocol/commands'
import type { BlockOptions, SectionTarget } from '../protocol/commands'
import { parseRowDescriptor } from '../protocol/fdoca'
import { RowDecoder, parseSqlcard } from '../protocol/sql'
import type { ColumnDescriptor, Row, SqlCa } from '../protocol/sql'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'
import { blockOptions } from './options'
import type { QueryOptions } from './options'
import { warningsOf } from './result'
import type { SqlWarning } from './result'
import { rowShaper } from './rows'
import type { ResultRow } from './rows'
import { commitEntry } from './unit-of-work'

/** SQLCODE +100: no more rows. */
const NOT_FOUND = 100

/**
 * An open query: rows are fetched one query block at a time, when the rows
 * already fetched have been read, so memory stays bounded by the block size.
 * Iterate it with `for await`, or call `next()`; leaving a loop early, or
 * `close()`, closes the cursor on the server. The cursor's package section
 * is given back when it closes.
 */
export class Cursor implements AsyncIterable<ResultRow> {
  /** Warnings from opening and fetching (positive SQLCODEs). */
  readonly warnings: SqlWarning[] = []
  private readonly shape: (row: Row) => ResultRow
  private readonly blocks: BlockOptions
  private decoder: RowDecoder | undefined
  private rows: Row[] = []
  private index = 0
  private instance = 0n
  /** The server has sent its last row. */
  private ended = false
  /** The cursor is open on the server (not closed implicitly or by CLSQRY). */
  private serverOpen = true
  private closed = false

  private constructor(
    private readonly session: Session,
    private readonly target: SectionTarget,
    readonly columns: ColumnDescriptor[],
    private readonly options: QueryOptions,
    private readonly onClose: () => void,
  ) {
    this.shape = rowShaper(columns, options.rowMode)
    this.blocks = blockOptions(options)
  }

  /**
   * A cursor from the replies to OPNQRY. If the open failed, `onClose` runs
   * and the error is thrown.
   */
  static fromOpenReplies(
    session: Session,
    target: SectionTarget,
    columns: ColumnDescriptor[],
    replies: readonly DdmObject[],
    options: QueryOptions,
    onClose: () => void,
  ): Cursor {
    const cursor = new Cursor(session, target, columns, options, onClose)
    try {
      cursor.absorb(replies, 'opening the query')
    } catch (err) {
      cursor.closed = true
      onClose()
      throw err
    }
    return cursor
  }

  /** True once every row has been read or the cursor was closed. */
  get done(): boolean {
    return this.closed || (this.ended && this.index >= this.rows.length)
  }

  /** The next row, or undefined after the last one (the cursor is then closed). */
  async next(options: RequestOptions = {}): Promise<ResultRow | undefined> {
    while (this.index >= this.rows.length) {
      if (this.closed) return undefined
      if (this.ended) {
        await this.close(options)
        return undefined
      }
      await this.fetch(options)
    }
    const row = this.rows[this.index]!
    this.rows[this.index++] = undefined as unknown as Row
    return this.shape(row)
  }

  /**
   * The rows already fetched, or the next block's rows; an empty array
   * after the last row. Lets a caller take rows a block at a time.
   */
  async nextRows(options: RequestOptions = {}): Promise<ResultRow[]> {
    if (this.index >= this.rows.length) {
      const first = await this.next(options)
      if (first === undefined) return []
      return [first, ...this.drain()]
    }
    return this.drain()
  }

  async *[Symbol.asyncIterator](): AsyncIterator<ResultRow> {
    try {
      for (;;) {
        const row = await this.next(this.options)
        if (row === undefined) return
        yield row
      }
    } finally {
      await this.close()
    }
  }

  /** Close the cursor (CLSQRY if it is still open on the server). Safe to call twice. */
  async close(options: RequestOptions = {}): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.rows = []
    try {
      if (this.serverOpen && this.session.state !== 'failed' && this.session.state !== 'closed') {
        await this.closeOnServer(options)
      }
    } finally {
      this.onClose()
    }
  }

  private drain(): ResultRow[] {
    const out = this.rows.slice(this.index).map(this.shape)
    this.rows = []
    this.index = 0
    return out
  }

  private async fetch(options: RequestOptions) {
    const payload = buildCntqry(this.target, this.instance, this.blocks)
    try {
      const [replies] = replyGroups(
        await this.session.request([{ type: DssType.REQUEST, payload }], options),
      )
      this.absorb(replies!, 'fetching rows')
    } catch (err) {
      await this.close().catch(() => {})
      throw err
    }
  }

  private async closeOnServer(options: RequestOptions) {
    const entries: ChainEntry[] = [
      { type: DssType.REQUEST, payload: buildClsqry(this.target, this.instance) },
    ]
    if (this.session.autocommit) entries.push(commitEntry())
    const groups = replyGroups(await this.session.request(entries, options))
    this.serverOpen = false
    const replies = groups[0]!
    // QRYNOPRM: the server had closed it already (e.g. a commit without hold).
    if (replies.some((o) => o.codePoint === CP.QRYNOPRM)) return
    const failure = replyFailure(replies, this.replyOptions('closing the query'))
    if (failure) throw failure
  }

  /** Take in the replies to OPNQRY or CNTQRY: descriptor, rows, LOBs, end of data. */
  private absorb(replies: readonly DdmObject[], context: string) {
    const ended = replies.some((o) => QUERY_ENDS.has(o.codePoint))
    if (ended) {
      this.ended = true
      this.serverOpen = false
    }
    const failure = replyFailure(replies, this.replyOptions(context))
    if (failure) throw failure
    this.rows = []
    this.index = 0
    const descriptor = replies.filter((o) => o.codePoint === CP.QRYDSC).map((o) => o.data)
    if (descriptor.length > 0) this.decoder = this.makeDecoder(descriptor)
    let afterEnd = false
    for (const obj of replies) {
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
      if (this.ended) this.decoder.finish()
    } else if (!this.ended) {
      throw new Db2Error(`${context}: the server sent no query descriptor (QRYDSC)`)
    }
  }

  private rowSqlca(sqlca: SqlCa) {
    if (sqlca.sqlcode < 0) throw sqlError(sqlca)
    if (sqlca.sqlcode === NOT_FOUND) this.ended = true
    else this.warnings.push(...warningsOf(sqlca))
  }

  /** The SQLCARD after OPNQRYRM (warnings) or after ENDQRYRM (+100 or a fetch error). */
  private statementSqlca(sqlca: SqlCa | undefined, afterEnd: boolean) {
    if (!sqlca) return
    if (sqlca.sqlcode < 0) throw sqlError(sqlca)
    if (!afterEnd || sqlca.sqlcode !== NOT_FOUND) this.warnings.push(...warningsOf(sqlca))
  }

  private makeDecoder(parts: Uint8Array[]): RowDecoder {
    const { server } = this.session
    return new RowDecoder(parseRowDescriptor(parts), {
      littleEndian: server.littleEndian,
      ccsids: server.ccsids,
      sqlcaCodec: this.session.sql.reply.sqlcard.codec,
      types: this.options.types,
    })
  }

  private requireDecoder(): RowDecoder {
    if (!this.decoder) throw new Db2Error('the server sent rows before their descriptor (QRYDSC)')
    return this.decoder
  }

  private replyOptions(context: string) {
    return { ...this.session.sql.reply, context }
  }
}

/** Replies after which the cursor is no longer open on the server. */
const QUERY_ENDS = new Set<number>([CP.ENDQRYRM, CP.ABNUOWRM, CP.QRYNOPRM])
