import { Db2ProtocolError } from '../../errors'
import type { Codec } from '../../encoding'
import { SqlType, sqlTypeName, sqlTypeNullable, timestampScale } from '../../types'
import { SqlFieldReader } from './field-reader'
import { readSqlcaGroup } from './sqlcard'
import type { SqlCa } from './sqlcard'

/** One column (or parameter) of a described statement, from an SQLDARD. */
export interface ColumnDescriptor {
  /** Column name, or the generated name (`1`, `2`, ...) of an unnamed expression. */
  name: string
  /** True when the server made the name up because the expression has none. */
  unnamed: boolean
  /** Column label (Db2 for z/OS and IBM i `LABEL ON`), or ''. */
  label: string
  /** Db2 type name, e.g. `VARCHAR`, `DECIMAL`, `CHAR FOR BIT DATA`. */
  typeName: string
  /** SQLTYPE code, with the nullable bit cleared. */
  sqlType: number
  nullable: boolean
  /** Bytes, or characters for graphic types; the maximum for varying and LOB types. */
  length: number
  /** Digits of a DECIMAL or NUMERIC; 0 otherwise. */
  precision: number
  /** Fraction digits of a DECIMAL, NUMERIC or TIMESTAMP; 0 otherwise. */
  scale: number
  /** CCSID of character data; 0 for numbers, dates and binary data. */
  ccsid: number
  /** Distinct or structured type, when the column has one. */
  userType?: { schema: string; name: string }
  /** Extended describe (TYPSQLDA 4/5) only: where the column comes from. */
  schema?: string
  table?: string
  baseColumn?: string
  /** Extended describe: the column is part of a key. */
  keyMember?: boolean
  /** Extended describe: the column can be updated through this cursor. */
  updatable?: boolean
  /** Extended describe: 0 when not generated, else Db2's generated-column kind. */
  generated?: number
  /** Extended describe: the column is IMPLICITLY HIDDEN. */
  hidden?: boolean
  /** Extended input describe of a CALL: the parameter's IN/OUT mode code; 0 otherwise. */
  parameterMode?: number
}

export interface Sqldard {
  /** Warnings or the error of the PREPARE or DESCRIBE, when the server sent an SQLCA. */
  sqlca: SqlCa | undefined
  columns: ColumnDescriptor[]
}

export interface SqldardOptions {
  /** Numbers are little-endian (TYPDEFNAM QTDSQLX86). */
  littleEndian: boolean
  /** Codec for single-byte (VCS) names: the session's SBC CCSID. */
  codec: Codec
  /** Codec for mixed (VCM) names: the session's MBC CCSID. Defaults to `codec`. */
  mixedCodec?: Codec
  /**
   * SQLAM level the server agreed to in EXCSATRD. Below 10 the SQLDARD has
   * the DRDA 4 layout, without the SQLAM 10 additions. Default 10.
   */
  sqlam?: number
}

/** SQLAM level from which the SQLDARD carries the fields Db2 LUW 11.5 sends. */
const SQLAM_10 = 10

/**
 * Parse SQLDARD (DRDA: SQLCARD, SQLDHGRP, SQLNUMROW and one SQLDAGRP per
 * column). At SQLAM 10, as Db2 LUW 11.5 sends it, it has fields the DRDA 4
 * layout lacks: 8 bytes after SQLCCSID, two shorts in SQLDXGRP, and empty
 * strings at the end of SQLDHGRP, SQLUDTGRP and SQLDXGRP (shown by live
 * captures in test/fixtures/recorded/driver-*.hex). A server that agrees to
 * a lower SQLAM level (Db2 9 for z/OS documents 3-8) sends the DRDA 4 layout,
 * as Apache Derby writes it; no capture from a real z/OS confirms that yet.
 * The parse must end exactly at the end of the data, so a layout mistake
 * fails loudly.
 */
export function parseSqldard(data: Uint8Array, options: SqldardOptions): Sqldard {
  const mixed = options.mixedCodec ?? options.codec
  const level10 = (options.sqlam ?? SQLAM_10) >= SQLAM_10
  const { sqlca, end } = readSqlcaGroup(data, 0, options)
  const r = new SqlFieldReader(data, end, options)
  if (r.remaining === 0) return { sqlca, columns: [] }
  skipStatementHeader(r, level10)
  const count = r.i16()
  const columns: ColumnDescriptor[] = []
  for (let i = 0; i < count; i++) columns.push(readColumn(r, mixed, level10))
  if (r.remaining !== 0) {
    throw new Db2ProtocolError(`SQLDARD has ${r.remaining} bytes after ${count} columns`, {
      offset: r.pos,
    })
  }
  return { sqlca, columns }
}

/** SQLDHGRP: cursor attributes of the statement. Not used yet. */
function skipStatementHeader(r: SqlFieldReader, level10: boolean) {
  if (!r.present()) return
  r.skip(12) // SQLDHOLD, SQLDRETURN, SQLDSCROLL, SQLDSENSITIVE, SQLDFCODE, SQLDKEYTYPE
  r.varbytes() // SQLDRDBNAM
  skipNamePair(r) // SQLDSCHEMA
  // SQLAM 10 adds 6 more bytes, zero in every capture: read as three
  // empty strings so that text there would still parse.
  if (level10) for (let i = 0; i < 3; i++) r.varbytes()
}

const skipNamePair = (r: SqlFieldReader) => {
  r.varbytes()
  r.varbytes()
}

function readColumn(r: SqlFieldReader, mixed: Codec, level10: boolean): ColumnDescriptor {
  const precision = r.i16()
  let scale = r.i16()
  const length = Number(r.i64())
  const rawType = r.i16()
  const ccsid = r.u16be()
  if (level10) r.skip(8) // SQLAM 10 addition, zero for every column type seen
  const sqlType = rawType & ~1
  // Db2 gives a TIMESTAMP's fraction digits only through its length.
  if (sqlType === SqlType.TIMESTAMP) scale = timestampScale(length)
  // TIMESTAMP WITH TIME ZONE: the timestamp, then `+hh:mm`.
  if (sqlType === SqlType.TIMESTAMP_WITH_TIME_ZONE) scale = timestampScale(length - 6)
  const column: ColumnDescriptor = {
    name: '',
    unnamed: false,
    label: '',
    typeName: sqlTypeName(sqlType, length, ccsid),
    sqlType,
    nullable: sqlTypeNullable(rawType),
    length,
    precision,
    scale,
    ccsid,
  }
  if (r.present()) readOptionalGroup(r, column, mixed, level10)
  return column
}

/** SQLDOPTGRP: names and labels, then SQLUDTGRP and SQLDXGRP. */
function readOptionalGroup(r: SqlFieldReader, c: ColumnDescriptor, mixed: Codec, level10: boolean) {
  c.unnamed = r.i16() !== 0
  c.name = r.name(mixed)
  c.label = r.name(mixed)
  r.name(mixed) // SQLCOMMENTS
  if (r.present()) {
    r.i32() // SQLUDTXTYPE: 1 distinct, 2 structured, 3 reference
    r.varbytes() // SQLUDTRDB
    const schema = r.name(mixed).trimEnd()
    const name = r.name(mixed)
    c.userType = { schema, name }
    skipNamePair(r)
  }
  if (r.present()) readExtendedGroup(r, c, mixed, level10)
}

/** SQLDXGRP: extended describe information. */
function readExtendedGroup(r: SqlFieldReader, c: ColumnDescriptor, mixed: Codec, level10: boolean) {
  c.keyMember = r.i16() !== 0
  c.updatable = r.i16() !== 0
  c.generated = r.i16()
  c.parameterMode = r.i16()
  if (level10) {
    r.i16() // SQLAM 10 addition, zero so far
    c.hidden = r.i16() !== 0
  }
  r.varbytes() // SQLXRDBNAM
  r.name(mixed) // SQLXCORNAME: correlation name
  c.table = r.name(mixed) || undefined
  c.schema = r.name(mixed).trimEnd() || undefined
  c.baseColumn = r.name(mixed) || undefined
  if (level10) skipNamePair(r)
}
