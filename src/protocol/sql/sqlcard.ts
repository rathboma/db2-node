import { Db2ProtocolError } from '../../errors'
import type { Codec } from '../../encoding'
import { SqlFieldReader } from './field-reader'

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
  /** The statement diagnostics (SQLDIAGSTT), when the server sent them. */
  diagnostics?: SqlDiagnostics
}

/**
 * DRDA SQLDIAGSTT: statement-level diagnostics. Db2 only sends them when the
 * client asks for diagnostics (DIAGLVL), which the driver does not yet do.
 */
export interface SqlDiagnostics {
  functionCode: number
  costEstimate: number
  lastRow: number
  rowCount: bigint
}

export interface SqlcardOptions {
  /** Numbers are little-endian (TYPDEFNAM QTDSQLX86) rather than big-endian. */
  littleEndian: boolean
  /** Codec for the character fields (the single-byte CCSID from TYPDEFOVR). */
  codec: Codec
  /** Codec for mixed-byte fields (SQLERRMSG_m); defaults to `codec`. */
  mixedCodec?: Codec
}

/** Db2 separates SQLERRMC message tokens with X'FF'. */
const TOKEN_SEPARATOR = 0xff
/** FD:OCA null indicator of a nullable group. */
const NULL_GROUP = 0xff
/** SQLDIAGSTT after its null indicator: 7 I4, 3 I8 and 8 FCS(1) fields. */
const SQLDIAGSTT_LENGTH = 7 * 4 + 3 * 8 + 8

/**
 * Parse SQLCARD data. Returns undefined when the SQLCA group is null, which
 * means the statement succeeded with nothing to report.
 */
export function parseSqlcard(data: Uint8Array, options: SqlcardOptions): SqlCa | undefined {
  const { sqlca, end } = readSqlcaGroup(data, 0, options)
  if (end !== data.length) {
    throw new Db2ProtocolError(`SQLCARD has ${data.length - end} bytes after the SQLCA`, {
      offset: end,
    })
  }
  return sqlca
}

/**
 * Read an SQLCAGRP (with its SQLCAXGRP and SQLDIAGGRP) at `offset`: the form
 * it takes inside SQLCARD, SQLDARD and every QRYDTA row. `end` is the offset
 * just past it.
 */
export function readSqlcaGroup(
  data: Uint8Array,
  offset: number,
  options: SqlcardOptions,
): { sqlca: SqlCa | undefined; end: number } {
  const r = new SqlFieldReader(data, offset, options)
  if (r.u8() === NULL_GROUP) return { sqlca: undefined, end: r.pos }
  // DRDA SQLCAGRP: SQLCODE, SQLSTATE, SQLERRPROC, SQLCAXGRP, SQLDIAGGRP.
  const ca: SqlCa = {
    sqlcode: r.i32(),
    sqlstate: r.chars(5),
    sqlerrproc: r.chars(8).trimEnd(),
    sqlerrd: [],
    sqlwarn: '',
    rdbName: '',
    tokens: [],
  }
  if (r.u8() !== NULL_GROUP) readSqlcaxgrp(r, ca, options)
  const diagnostics = readSqldiaggrp(r)
  if (diagnostics) ca.diagnostics = diagnostics
  return { sqlca: ca, end: r.pos }
}

/** DRDA SQLCAXGRP (SQLAM 7 and later): SQLERRD, SQLWARN, RDB name, tokens. */
function readSqlcaxgrp(r: SqlFieldReader, ca: SqlCa, options: SqlcardOptions) {
  for (let i = 0; i < 6; i++) ca.sqlerrd.push(r.i32())
  ca.sqlwarn = r.chars(11)
  ca.rdbName = r.varchars().trimEnd()
  // SQLERRMSG_m (mixed) and SQLERRMSG_s (single byte): one of them holds the tokens.
  const mixed = r.varbytes()
  const single = r.varbytes()
  ca.tokens =
    mixed.length > 0
      ? splitTokens(mixed, options.mixedCodec ?? options.codec)
      : splitTokens(single, options.codec)
}

/**
 * DRDA SQLDIAGGRP: SQLDIAGSTT, then the SQLDIAGCI condition and SQLDIAGCN
 * connection arrays, each nullable. Db2 sends the group null unless the
 * client asked for diagnostics, so the arrays are not decoded.
 */
function readSqldiaggrp(r: SqlFieldReader): SqlDiagnostics | undefined {
  if (r.u8() === NULL_GROUP) return undefined
  let diagnostics: SqlDiagnostics | undefined
  if (r.u8() !== NULL_GROUP) {
    const start = r.pos
    diagnostics = {
      functionCode: r.i32(),
      costEstimate: r.i32(),
      lastRow: r.i32(),
      rowCount: 0n,
    }
    r.skip(16) // SQLDSNPM, SQLDSNRS, SQLDSRNS, SQLDSDCOD
    diagnostics.rowCount = r.i64()
    r.skip(SQLDIAGSTT_LENGTH - (r.pos - start))
  }
  for (const array of ['condition (SQLDIAGCI)', 'connection (SQLDIAGCN)']) {
    if (r.u8() !== NULL_GROUP) {
      throw new Db2ProtocolError(`SQLDIAGGRP ${array} rows are not supported`, {
        offset: r.pos - 1,
      })
    }
  }
  return diagnostics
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
