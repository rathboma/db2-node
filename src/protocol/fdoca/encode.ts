import { Db2ProtocolError } from '../../errors'
import {
  encodeDate,
  encodeDecfloat,
  encodeFloat,
  encodeInteger,
  toBoolean,
  encodePacked,
  encodeTime,
  encodeTimestamp,
  encodeTimestampTz,
  timestampScale,
  isLobSource,
  lobBytes,
  toBytes,
  toText,
} from '../../types'
import type { FieldDescriptor } from './layout'

/** Descriptor length of a LOB field: X'8000' plus a 9-byte placeholder. */
export const LOB_PLACEHOLDER = 0x8009
/** Placeholder status: the value is in an EXTDTA object after the row. */
export const EXTDTA_FOLLOWS = 0x02

/** UTF-8 for character parameters: the driver always sends mixed data as CCSID 1208. */
const utf8 = (s: string) => Buffer.from(s, 'utf8')

/**
 * Encode one non-null parameter value for its field, without the null
 * indicator. A LOB field returns its placeholder (the value's length); the
 * value itself goes in `lobData` for an EXTDTA object, or, for a stream
 * (`isLobSource`), in `lobStream`, with the length left unknown.
 */
export function encodeCell(
  f: FieldDescriptor,
  value: unknown,
  littleEndian: boolean,
): { cell: Buffer; lobData?: Buffer; lobStream?: AsyncIterable<Uint8Array> } {
  if (isLobSource(value)) {
    if (f.kind !== 'lob')
      throw new TypeError('only LOB parameters (BLOB, CLOB, DBCLOB, XML) take a stream')
    return { cell: lobPlaceholder(undefined, f), lobStream: lobBytes(value) }
  }
  switch (f.kind) {
    case 'integer':
      return { cell: encodeInteger(value, f.length as 2 | 4 | 8, littleEndian) }
    case 'float':
      return { cell: encodeFloat(value, f.length as 4 | 8, littleEndian) }
    case 'decimal':
      return { cell: encodePacked(value, f.precision, f.scale) }
    case 'decfloat':
      return { cell: encodeDecfloat(value, f.length as 8 | 16) }
    case 'boolean':
      return { cell: Buffer.of(toBoolean(value) ? 1 : 0) }
    case 'date':
      return { cell: fixedText(encodeDate(value), f.length) }
    case 'time':
      return { cell: fixedText(encodeTime(value), f.length) }
    case 'timestamp':
      return { cell: fixedText(encodeTimestamp(value, timestampScale(f.length)), f.length) }
    case 'timestamptz':
      // Sent as VARCHAR text (see parameter-fields.ts), which Db2 casts.
      return { cell: varying(utf8(encodeTimestampTz(value)), f) }
    case 'varying':
    case 'rowid':
      return { cell: varying(f.charset === 'binary' ? toBytes(value) : utf8(toText(value)), f) }
    case 'lob': {
      const data = f.charset === 'binary' ? toBytes(value) : utf8(toText(value))
      return { cell: lobPlaceholder(data.length, f), lobData: data }
    }
    default:
      throw new Db2ProtocolError(`cannot send parameters of DRDA kind ${f.kind}`)
  }
}

function fixedText(text: string, length: number): Buffer {
  const out = Buffer.alloc(length, 0x20)
  out.write(text, 'latin1')
  return out
}

function varying(data: Buffer, f: FieldDescriptor): Buffer {
  if (data.length > f.length) {
    throw new RangeError(`value of ${data.length} bytes is longer than ${f.length}`)
  }
  const out = Buffer.allocUnsafe(2 + data.length)
  out.writeUInt16BE(data.length, 0)
  data.copy(out, 2)
  return out
}

/**
 * A LOB parameter's placeholder, laid out like the ones Db2 sends in rows
 * (descriptor length X'8009'): status X'02' (the value follows in EXTDTA),
 * then the length as 8 bytes big-endian, all ones when not known (a
 * stream). Db2 refuses other sizes.
 */
function lobPlaceholder(n: number | undefined, f: FieldDescriptor): Buffer {
  if (f.length !== LOB_PLACEHOLDER) {
    throw new Db2ProtocolError(`LOB parameters need descriptor length X'8009'`)
  }
  const out = Buffer.alloc(9, 0xff)
  out[0] = EXTDTA_FOLLOWS
  if (n !== undefined) out.writeBigUInt64BE(BigInt(n), 1)
  return out
}
