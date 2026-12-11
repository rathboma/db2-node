import { Db2Error, Db2ProtocolError, TruncatedDataError } from '../../errors'
import type { Codec } from '../../encoding'
import { typeOptions } from '../../types'
import type { TypeOptions } from '../../types'
import { Cursor, LobReference, charCodec, decodeCell } from '../fdoca'
import type { CellContext, PendingLob, RowLayout, SessionCcsids } from '../fdoca'
import { readSqlcaGroup } from './sqlcard'
import type { SqlCa } from './sqlcard'

export interface RowDecoderOptions {
  /** Numbers are little-endian (TYPDEFNAM QTDSQLX86). */
  littleEndian: boolean
  /** REAL and DOUBLE are System/370 hexadecimal floats (TYPDEFNAM QTDSQL370). Default false. */
  hexFloat?: boolean
  /** Character CCSIDs of the session (ACCRDBRM TYPDEFOVR). */
  ccsids: SessionCcsids
  /** Codec for the row SQLCA's character fields: the SBC CCSID's. */
  sqlcaCodec: Codec
  types?: Partial<TypeOptions>
}

/** Column values of one row, in descriptor order. */
export type Row = unknown[]

/**
 * A row SQLCA and where it came: `row` is the number of rows decoded before
 * it, so a warning that came with a row has the index of that row, and an
 * error or SQLCODE 100 (no data group) the index the next row would have.
 */
export interface RowSqlca {
  sqlca: SqlCa
  row: number
}

type Waiting = { row: Row; lobs: { index: number; lob: PendingLob }[] }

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
  private readonly waiting: Waiting[] = []
  /** Rows decoded so far, complete or waiting for LOBs. */
  private decoded = 0
  /** Set by an error that leaves the stream position unknown. */
  private failure: Db2Error | undefined

  constructor(
    readonly layout: RowLayout,
    private readonly options: RowDecoderOptions,
  ) {
    this.ctx = {
      littleEndian: options.littleEndian,
      hexFloat: options.hexFloat ?? false,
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
   * with a row. Any error other than a row cut short by the end of the
   * block leaves the decoder failed: every later call throws it again.
   */
  pushQrydta(data: Uint8Array): RowSqlca[] {
    this.checkUsable()
    const buf = this.tail.length > 0 ? Buffer.concat([this.tail, data]) : data
    const c = new Cursor(buf)
    const sqlcas: RowSqlca[] = []
    while (c.pos < buf.length) {
      const start = c.pos
      try {
        // Read the whole row before keeping its SQLCA, so a row split
        // across blocks reports its SQLCA once.
        const sqlca = this.readRowSqlca(c)
        const values = c.u8() >= 0x80 ? undefined : this.readValues(c)
        if (sqlca) sqlcas.push({ sqlca, row: this.decoded })
        if (values) this.addRow(values)
      } catch (err) {
        if (err instanceof TruncatedDataError) {
          this.tail = buf.slice(start)
          return sqlcas
        }
        throw this.fail(err)
      }
    }
    this.tail = new Uint8Array(0)
    return sqlcas
  }

  /** Give the next EXTDTA object (one LOB value) to the row that waits for it. */
  pushExtdta(data: Uint8Array): void {
    this.checkUsable()
    try {
      this.fillLob(data)
    } catch (err) {
      throw this.fail(err)
    }
    this.release()
  }

  /** Rows that are complete, LOBs included. */
  takeRows(): Row[] {
    return this.ready.splice(0)
  }

  /** Check that nothing was left half-read at the end of a query. */
  finish(): void {
    this.checkUsable()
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

  private fillLob(data: Uint8Array): void {
    const next = this.waiting[0]
    const lob = next?.lobs.shift()
    if (!next || !lob) throw new Db2ProtocolError('EXTDTA with no LOB column waiting for it')
    const { field, length } = lob.lob
    // A nullable LOB's EXTDTA starts with a null indicator; the row already
    // said the value is not null.
    if (field.nullable && data[0] !== 0) {
      throw new Db2ProtocolError('EXTDTA null indicator for a LOB the row says is not null')
    }
    const body = field.nullable ? data.subarray(1) : data
    // The length in the row counts bytes (characters for DBCS).
    const bytes = field.charset === 'dbc' ? body.length / 2 : body.length
    if (length >= 0 && bytes !== length) {
      throw new Db2ProtocolError(`EXTDTA has ${bytes} bytes, the row said ${length}`)
    }
    next.row[lob.index] =
      field.charset === 'binary'
        ? Buffer.from(body)
        : charCodec(field, this.ctx.ccsids).decode(body)
  }

  private checkUsable(): void {
    if (this.failure) throw this.failure
  }

  /** Remember an error that leaves the stream position unknown. */
  private fail(err: unknown): Db2Error {
    this.failure =
      err instanceof Db2Error
        ? err
        : new Db2ProtocolError(`bad query data: ${(err as Error).message}`, { cause: err })
    return this.failure
  }

  private readValues(c: Cursor): Waiting {
    const fields = this.layout.fields
    const row: Row = new Array(fields.length)
    const lobs: Waiting['lobs'] = []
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

  private addRow(entry: Waiting) {
    this.decoded++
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
  typeof v === 'object' &&
  v !== null &&
  'field' in v &&
  'length' in v &&
  !Buffer.isBuffer(v) &&
  !(v instanceof LobReference)
