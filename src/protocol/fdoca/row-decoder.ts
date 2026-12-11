import { Db2ProtocolError } from '../../errors'
import type { Codec } from '../../encoding'
import { typeOptions } from '../../types'
import type { TypeOptions } from '../../types'
import { TruncatedDataError } from '../sql/field-reader'
import { readSqlcaGroup } from '../sql/sqlcard'
import type { SqlCa } from '../sql/sqlcard'
import { Cursor, charCodec, decodeCell } from './cells'
import type { CellContext, PendingLob, SessionCcsids } from './cells'
import type { RowLayout } from './layout'

export interface RowDecoderOptions {
  /** Numbers are little-endian (TYPDEFNAM QTDSQLX86). */
  littleEndian: boolean
  /** Character CCSIDs of the session (ACCRDBRM TYPDEFOVR). */
  ccsids: SessionCcsids
  /** Codec for the row SQLCA's character fields: the SBC CCSID's. */
  sqlcaCodec: Codec
  types?: Partial<TypeOptions>
}

/** Column values of one row, in descriptor order. */
export type Row = unknown[]

/**
 * Decodes QRYDTA against a row layout. Each row is an SQLCAGRP (null unless
 * the server reports something for that row) and the SQLDTAGRP of column
 * values. Rows may be split across query blocks, so a partial row is kept
 * until the next block. LOB values arrive in EXTDTA objects after their row:
 * feed them to `pushExtdta` in order; a row is ready once all its LOBs are.
 */
export class RowDecoder {
  private readonly ctx: CellContext
  private tail: Uint8Array = new Uint8Array(0)
  private readonly ready: Row[] = []
  /** Rows still waiting for LOB values, oldest first. */
  private readonly waiting: { row: Row; lobs: { index: number; lob: PendingLob }[] }[] = []

  constructor(
    readonly layout: RowLayout,
    private readonly options: RowDecoderOptions,
  ) {
    this.ctx = {
      littleEndian: options.littleEndian,
      ccsids: options.ccsids,
      types: typeOptions(options.types),
    }
  }

  /** True when the last block ended inside a row. */
  get hasPartialRow(): boolean {
    return this.tail.length > 0
  }

  /** LOB values the decoded rows still wait for. */
  get pendingLobs(): number {
    return this.waiting.reduce((n, w) => n + w.lobs.length, 0)
  }

  /**
   * Decode the rows in one QRYDTA object. Returns the row SQLCAs it held:
   * SQLCODE 100 at the end of the data, an error, or warnings that came
   * with a row.
   */
  pushQrydta(data: Uint8Array): SqlCa[] {
    const buf = this.tail.length > 0 ? Buffer.concat([this.tail, data]) : data
    const c = new Cursor(buf)
    const sqlcas: SqlCa[] = []
    while (c.pos < buf.length) {
      const start = c.pos
      try {
        const sqlca = this.readRowSqlca(c)
        if (sqlca) sqlcas.push(sqlca)
        if (c.u8() >= 0x80) continue // no data group: an SQLCA-only row
        this.addRow(this.readValues(c))
      } catch (err) {
        if (!(err instanceof TruncatedDataError)) throw err
        this.tail = buf.slice(start)
        return sqlcas
      }
    }
    this.tail = new Uint8Array(0)
    return sqlcas
  }

  /** Give the next EXTDTA object (one LOB value) to the row that waits for it. */
  pushExtdta(data: Uint8Array): void {
    const next = this.waiting[0]
    const lob = next?.lobs.shift()
    if (!next || !lob) throw new Db2ProtocolError('EXTDTA with no LOB column waiting for it')
    // A nullable LOB's EXTDTA starts with a null indicator; the row already
    // said the value is not null.
    const body = lob.lob.field.nullable ? data.subarray(1) : data
    next.row[lob.index] =
      lob.lob.field.charset === 'binary'
        ? Buffer.from(body)
        : charCodec(lob.lob.field, this.ctx.ccsids).decode(body)
    this.release()
  }

  /** Rows that are complete, LOBs included. */
  takeRows(): Row[] {
    return this.ready.splice(0)
  }

  /** Check that nothing was left half-read at the end of a query. */
  finish(): void {
    if (this.hasPartialRow) throw new Db2ProtocolError('query data ended inside a row')
    if (this.pendingLobs > 0) {
      throw new Db2ProtocolError(`query data ended with ${this.pendingLobs} LOB values missing`)
    }
  }

  private readRowSqlca(c: Cursor): SqlCa | undefined {
    const { sqlca, end } = readSqlcaGroup(c.data, c.pos, {
      littleEndian: this.options.littleEndian,
      codec: this.options.sqlcaCodec,
    })
    c.pos = end
    return sqlca
  }

  private readValues(c: Cursor): { row: Row; lobs: { index: number; lob: PendingLob }[] } {
    const fields = this.layout.fields
    const row: Row = new Array(fields.length)
    const lobs: { index: number; lob: PendingLob }[] = []
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i]!
      if (f.nullable && c.u8() >= 0x80) {
        row[i] = null
        continue
      }
      const value = decodeCell(c, f, this.ctx)
      if (isPending(value)) lobs.push({ index: i, lob: value })
      row[i] = value
    }
    return { row, lobs }
  }

  private addRow(entry: { row: Row; lobs: { index: number; lob: PendingLob }[] }) {
    this.waiting.push(entry)
    this.release()
  }

  /** Move rows whose LOBs have all arrived to `ready`, keeping order. */
  private release() {
    while (this.waiting.length > 0 && this.waiting[0]!.lobs.length === 0) {
      this.ready.push(this.waiting.shift()!.row)
    }
  }
}

const isPending = (v: unknown): v is PendingLob =>
  typeof v === 'object' && v !== null && 'field' in v && 'length' in v && !Buffer.isBuffer(v)
