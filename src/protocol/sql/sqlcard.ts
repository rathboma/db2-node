import { Db2ProtocolError } from '../../errors'
import type { Codec } from '../../encoding'

/**
 * The SQL communications area from an SQLCARD reply object (DRDA C114,
 * SQLCAGRP): the outcome of an SQL statement or of ACCRDB.
 */
export interface SqlCa {
  /** Negative for errors, positive for warnings, 0 for success, 100 for no data. */
  sqlcode: number
  sqlstate: string
  /** Name of the server routine that reported the condition. */
  sqlerrproc: string
  /** SQLERRD1-6; SQLERRD3 is the row count of an INSERT/UPDATE/DELETE. */
  sqlerrd: number[]
  /** SQLWARN0-A flags, one character each (' ' when not set). */
  sqlwarn: string
  rdbName: string
  /** Message tokens (SQLERRMC) that fill the placeholders of the SQLCODE's message. */
  tokens: string[]
}

export interface SqlcardOptions {
  /** Numbers are little-endian (TYPDEFNAM QTDSQLX86) rather than big-endian. */
  littleEndian: boolean
  /** Codec for the character fields (the single-byte CCSID from TYPDEFOVR). */
  codec: Codec
}

/** Db2 separates SQLERRMC message tokens with X'FF'. */
const TOKEN_SEPARATOR = 0xff
const NULL_GROUP = 0xff

/**
 * Parse SQLCARD data. Returns undefined when the SQLCA group is null, which
 * means the statement succeeded with nothing to report. The diagnostics
 * group (SQLDIAGGRP) after the SQLCA is not parsed.
 */
export function parseSqlcard(data: Uint8Array, options: SqlcardOptions): SqlCa | undefined {
  const r = new FieldReader(data, options)
  if (r.u8() === NULL_GROUP) return undefined
  const sqlcode = r.i32()
  const sqlstate = r.chars(5)
  const sqlerrproc = r.chars(8).trimEnd()
  const ca: SqlCa = {
    sqlcode,
    sqlstate,
    sqlerrproc,
    sqlerrd: [],
    sqlwarn: '',
    rdbName: '',
    tokens: [],
  }
  if (r.u8() === NULL_GROUP) return ca
  // SQLCAXGRP (DRDA level 7 and later)
  for (let i = 0; i < 6; i++) ca.sqlerrd.push(r.i32())
  ca.sqlwarn = r.chars(11)
  ca.rdbName = r.varchars().trimEnd()
  const mixed = r.varbytes()
  const single = r.varbytes()
  ca.tokens = splitTokens(mixed.length > 0 ? mixed : single, options.codec)
  return ca
}

function splitTokens(bytes: Uint8Array, codec: Codec): string[] {
  if (bytes.length === 0) return []
  const tokens: string[] = []
  let start = 0
  for (let i = 0; i <= bytes.length; i++) {
    if (i === bytes.length || bytes[i] === TOKEN_SEPARATOR) {
      tokens.push(codec.decode(bytes, start, i))
      start = i + 1
    }
  }
  return tokens
}

/** Sequential reader for the fixed and varying fields of an SQLCA. */
class FieldReader {
  private pos = 0
  private readonly view: DataView

  constructor(
    private readonly data: Uint8Array,
    private readonly options: SqlcardOptions,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  }

  private need(n: number) {
    if (this.pos + n > this.data.length) {
      throw new Db2ProtocolError(
        `SQLCARD ends early: needs ${n} bytes, ${this.data.length - this.pos} left`,
        {
          offset: this.pos,
        },
      )
    }
  }

  u8(): number {
    this.need(1)
    return this.data[this.pos++]!
  }

  i32(): number {
    this.need(4)
    const v = this.view.getInt32(this.pos, this.options.littleEndian)
    this.pos += 4
    return v
  }

  chars(n: number): string {
    this.need(n)
    const s = this.options.codec.decode(this.data, this.pos, this.pos + n)
    this.pos += n
    return s
  }

  /** FD:OCA VCS/VCM: a 2-byte big-endian length, then the bytes. */
  varbytes(): Uint8Array {
    this.need(2)
    const n = this.view.getUint16(this.pos, false)
    this.pos += 2
    this.need(n)
    const out = this.data.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }

  varchars(): string {
    return this.options.codec.decode(this.varbytes())
  }
}
