import { Db2ProtocolError, TruncatedDataError } from '../../errors'
import { getCodec } from '../../encoding'
import type { Codec } from '../../encoding'
import {
  decodeBigint,
  decodeDate,
  decodeDecfloat,
  decodeDouble,
  decodeHexFloat,
  decodeHexReal,
  decodeInteger,
  decodePacked,
  decodeReal,
  decodeSmallint,
  decodeTime,
  decodeTimestamp,
  decodeTimestampTz,
  decodeZoned,
  packedLength,
} from '../../types'
import type { TypeOptions } from '../../types'
import { EXTDTA_FOLLOWS } from './encode'
import type { FieldDescriptor } from './layout'

/** CCSIDs for character data, from ACCRDBRM TYPDEFOVR. */
export interface SessionCcsids {
  sbc: number | undefined
  dbc: number | undefined
  mbc: number | undefined
}

export interface CellContext {
  littleEndian: boolean
  /** REAL and DOUBLE are System/370 hexadecimal floats (TYPDEFNAM QTDSQL370), not IEEE. */
  hexFloat?: boolean
  ccsids: SessionCcsids
  types: TypeOptions
}

/** A LOB value whose bytes come later, in an EXTDTA object. */
export interface PendingLob {
  field: FieldDescriptor
  /** Length from the row (bytes, or characters for DBCLOB); -1 when unknown (XML). */
  length: number
}

/** Bounds-checked position in received row data. */
export class Cursor {
  constructor(
    readonly data: Uint8Array,
    public pos = 0,
  ) {}

  take(n: number): number {
    if (this.pos + n > this.data.length) {
      throw new TruncatedDataError('row data ends early', { offset: this.pos })
    }
    const at = this.pos
    this.pos += n
    return at
  }

  u8(): number {
    return this.data[this.take(1)]!
  }

  u16be(): number {
    const at = this.take(2)
    return (this.data[at]! << 8) | this.data[at + 1]!
  }
}

const codecCache = new Map<number, Codec>()

/**
 * Codec for a field's character data, looked up when first needed: the
 * field's own CCSID when a late descriptor gave it one, else the session's
 * CCSID for its character set.
 */
export function charCodec(field: FieldDescriptor, ccsids: SessionCcsids): Codec {
  const ccsid = field.charset === 'binary' ? undefined : (field.ccsid ?? ccsids[field.charset])
  if (ccsid === undefined) {
    throw new Db2ProtocolError(`no ${field.charset.toUpperCase()} CCSID for character data`)
  }
  let codec = codecCache.get(ccsid)
  if (!codec) codecCache.set(ccsid, (codec = getCodec(ccsid)))
  return codec
}

/** Byte width of DBCS data, whose lengths count characters. */
const unitBytes = (f: FieldDescriptor) => (f.charset === 'dbc' ? 2 : 1)

/** Decode one non-null field at the cursor. */
export function decodeCell(c: Cursor, f: FieldDescriptor, ctx: CellContext): unknown {
  const d = c.data
  switch (f.kind) {
    case 'integer': {
      const at = c.take(f.length)
      if (f.length === 2) return decodeSmallint(d, at, ctx.littleEndian)
      if (f.length === 4) return decodeInteger(d, at, ctx.littleEndian)
      if (f.length === 8) return decodeBigint(d, at, ctx.littleEndian, ctx.types.bigint)
      if (f.length === 1) return (d[at]! << 24) >> 24
      throw new Db2ProtocolError(`integer of ${f.length} bytes`)
    }
    case 'float': {
      const at = c.take(f.length)
      if (ctx.hexFloat) return f.length === 4 ? decodeHexReal(d, at) : decodeHexFloat(d, at, 8)
      return f.length === 4
        ? decodeReal(d, at, ctx.littleEndian)
        : decodeDouble(d, at, ctx.littleEndian)
    }
    case 'decimal':
      return numeric(decodePacked(d, c.take(packedLength(f.precision)), f.precision, f.scale), ctx)
    case 'zoned':
      return numeric(decodeZoned(d, c.take(f.precision), f.precision, f.scale), ctx)
    case 'decfloat':
      return numeric(decodeDecfloat(d, c.take(f.length), f.length), ctx)
    case 'boolean':
      return d[c.take(1)] !== 0
    case 'date':
      return decodeDate(text(c, f, ctx, f.length), ctx.types.dates)
    case 'time':
      return decodeTime(text(c, f, ctx, f.length))
    case 'timestamp':
      return decodeTimestamp(text(c, f, ctx, f.length), ctx.types.dates)
    case 'timestamptz':
      return decodeTimestampTz(text(c, f, ctx, f.length).trimEnd(), ctx.types.dates)
    case 'fixed':
      return f.charset === 'binary' ? bytes(c, f.length) : text(c, f, ctx, f.length * unitBytes(f))
    case 'varying':
    case 'rowid': {
      const n = c.u16be() * unitBytes(f)
      return f.charset === 'binary' ? bytes(c, n) : text(c, f, ctx, n)
    }
    case 'lob':
      return lobPlaceholder(c, f, ctx)
  }
}

function numeric(text: string, ctx: CellContext): string | number {
  return ctx.types.decimal === 'number' ? Number(text) : text
}

function text(c: Cursor, f: FieldDescriptor, ctx: CellContext, n: number): string {
  const at = c.take(n)
  return charCodec(f, ctx.ccsids).decode(c.data, at, at + n)
}

function bytes(c: Cursor, n: number): Buffer {
  const at = c.take(n)
  return Buffer.from(c.data.subarray(at, at + n))
}

/** LOB status X'01' (DYNDTAFMT): the value follows inside the row. */
const LOB_INLINE = 0x01
/** LOB status X'03' (DYNDTAFMT): the server keeps the value; the row has a progressive reference. */
const LOB_REFERENCE = 0x03

/**
 * A LOB value left on the server: GETNXTCHK reads it by `reference` while
 * the cursor that returned it is open.
 */
export class LobReference {
  constructor(
    readonly field: FieldDescriptor,
    /** Length from the row: bytes, or characters for DBCLOB. */
    readonly length: number,
    /** The 8-byte progressive reference. */
    readonly reference: Buffer,
  ) {}
}

/**
 * The row holds a placeholder for a LOB (or XML) value: X'8000' plus its
 * size in the descriptor, a status byte and an 8-byte big-endian length,
 * all ones when not known. Status X'02': a non-empty value arrives as the
 * next EXTDTA object after the row. With DYNDTAFMT, X'01': the value
 * follows here; X'03': an 8-byte progressive reference follows.
 */
function lobPlaceholder(
  c: Cursor,
  f: FieldDescriptor,
  ctx: CellContext,
): PendingLob | LobReference | Buffer | string {
  const size = f.length & 0x7fff
  if (!(f.length & 0x8000) || size < 1 || size > 9) {
    throw new Db2ProtocolError(`unsupported LOB descriptor length X'${f.length.toString(16)}'`)
  }
  const at = c.take(size)
  const status = size === 9 ? c.data[at]! : EXTDTA_FOLLOWS
  if (status !== EXTDTA_FOLLOWS && status !== LOB_INLINE && status !== LOB_REFERENCE) {
    throw new Db2ProtocolError(`unsupported LOB status X'${status.toString(16)}'`)
  }
  let length = 0n
  for (let i = Math.max(0, size - 8); i < size; i++)
    length = (length << 8n) | BigInt(c.data[at + i]!)
  const unknown = length === (1n << BigInt(Math.min(size, 8) * 8)) - 1n
  if (status !== EXTDTA_FOLLOWS && (unknown || length > BigInt(Number.MAX_SAFE_INTEGER))) {
    throw new Db2ProtocolError(`LOB status X'0${status}' needs a known length`)
  }
  if (status === LOB_INLINE) {
    const n = Number(length) * unitBytes(f)
    return f.charset === 'binary' ? bytes(c, n) : text(c, f, ctx, n)
  }
  if (status === LOB_REFERENCE) {
    const ref = c.take(8)
    return new LobReference(f, Number(length), Buffer.from(c.data.subarray(ref, ref + 8)))
  }
  if (length === 0n) return f.charset === 'binary' ? Buffer.alloc(0) : ''
  return { field: f, length: unknown ? -1 : Number(length) }
}
