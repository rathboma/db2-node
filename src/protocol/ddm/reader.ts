import { Db2ProtocolError } from '../../errors'
import { describeCodePoint } from '../../trace'
import { DDM_EXTENDED, DDM_HEADER_LENGTH, DDM_MAX_SHORT_LENGTH } from './object'
import type { DdmObject } from './object'

/**
 * Reads consecutive `LL CP data` objects from a buffer, such as a DSS payload
 * or the parameters inside a command. Strict: any length that does not fit
 * is a Db2ProtocolError carrying the offset.
 */
export class DdmReader {
  private pos = 0

  /**
   * @param buf the bytes holding the objects, exactly
   * @param base offset of `buf` in the outermost buffer, for error messages
   */
  constructor(
    private readonly buf: Uint8Array,
    private readonly base = 0,
  ) {}

  /** True when every object has been read. */
  get done(): boolean {
    return this.pos >= this.buf.length
  }

  /** Code point of the next object, without reading it, or undefined at the end. */
  peekCodePoint(): number | undefined {
    if (this.buf.length - this.pos < DDM_HEADER_LENGTH) return undefined
    return u16(this.buf, this.pos + 2)
  }

  /** Read the next object. Throws at the end or on a malformed header. */
  next(): DdmObject {
    const obj = readDdmObject(this.buf, this.pos, this.base)
    this.pos += obj.length
    return obj
  }

  /** Read every remaining object. */
  readAll(): DdmObject[] {
    const out: DdmObject[] = []
    while (!this.done) out.push(this.next())
    return out
  }
}

/** Every `LL CP data` object in `buf`, which they must fill exactly. */
export function readDdmObjects(buf: Uint8Array, base = 0): DdmObject[] {
  return new DdmReader(buf, base).readAll()
}

/** The parameters (nested objects) inside a DDM object's data. */
export function readParameters(obj: DdmObject): DdmObject[] {
  return readDdmObjects(obj.data, obj.dataOffset)
}

/** Read one object at `pos` in `buf`. */
export function readDdmObject(buf: Uint8Array, pos: number, base = 0): DdmObject {
  const at = base + pos
  if (buf.length - pos < DDM_HEADER_LENGTH) {
    throw new Db2ProtocolError(`DDM header needs 4 bytes, ${buf.length - pos} left`, { offset: at })
  }
  const ll = u16(buf, pos)
  const codePoint = u16(buf, pos + 2)
  let header = DDM_HEADER_LENGTH
  let dataLength: number
  if ((ll & DDM_EXTENDED) === 0) {
    if (ll < DDM_HEADER_LENGTH)
      throw new Db2ProtocolError(`DDM length ${ll} is shorter than its header`, { offset: at })
    dataLength = ll - DDM_HEADER_LENGTH
  } else {
    // DDM: extended length. LL's low 15 bits give the header size: 4 plus
    // 4, 6 or 8 bytes of data length. 4 alone (X'8004') means the length is
    // unknown and the data runs to the end of the enclosing buffer.
    const extra = (ll & DDM_MAX_SHORT_LENGTH) - DDM_HEADER_LENGTH
    if (extra === 0) {
      dataLength = buf.length - pos - DDM_HEADER_LENGTH
    } else {
      if (extra !== 4 && extra !== 6 && extra !== 8) {
        throw new Db2ProtocolError(`bad DDM extended length field size ${extra}`, { offset: at })
      }
      if (buf.length - pos < DDM_HEADER_LENGTH + extra) {
        throw new Db2ProtocolError('DDM extended length is cut off', { offset: at })
      }
      header += extra
      dataLength = readLength(buf, pos + DDM_HEADER_LENGTH, extra, at)
    }
  }
  const end = pos + header + dataLength
  if (end > buf.length) {
    throw new Db2ProtocolError(
      `DDM object ${describeCodePoint(codePoint)} needs ${dataLength} data bytes, ${buf.length - pos - header} left`,
      { offset: at },
    )
  }
  return {
    codePoint,
    data: buf.subarray(pos + header, end),
    offset: at,
    dataOffset: at + header,
    length: header + dataLength,
  }
}

function readLength(buf: Uint8Array, pos: number, n: number, at: number): number {
  let v = 0
  for (let i = 0; i < n; i++) v = v * 256 + buf[pos + i]!
  if (!Number.isSafeInteger(v))
    throw new Db2ProtocolError('DDM extended length too large', { offset: at })
  return v
}

function u16(buf: Uint8Array, pos: number): number {
  return (buf[pos]! << 8) | buf[pos + 1]!
}
