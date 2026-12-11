import { DDM_EXTENDED, DDM_HEADER_LENGTH, DDM_MAX_SHORT_LENGTH } from './object'

const INITIAL_CAPACITY = 256
/** Data lengths up to this use 4 extended-length bytes, longer ones 8. */
const MAX_4_BYTE_LENGTH = 0x7fffffff

/**
 * Builds DDM objects: `begin(cp)` opens an object, `end()` closes it and fills
 * in its length, so objects nest naturally:
 *
 *     new DdmWriter()
 *       .begin(CP.EXCSAT)
 *       .param(CP.EXTNAM, extnam)
 *       .begin(CP.MGRLVLLS).u16(CP.AGENT).u16(7).end()
 *       .end()
 *       .finish()
 *
 * An object over 32767 bytes gets an extended length (DDM: LL = X'8008'
 * followed by a 4-byte data length, or X'800C' and 8 bytes).
 */
export class DdmWriter {
  private buf = Buffer.allocUnsafe(INITIAL_CAPACITY)
  private pos = 0
  private readonly open: number[] = []

  /** Bytes written so far. */
  get length(): number {
    return this.pos
  }

  /** Open an object with code point `cp`. */
  begin(codePoint: number): this {
    checkCodePoint(codePoint)
    this.ensure(DDM_HEADER_LENGTH)
    this.open.push(this.pos)
    this.buf.writeUInt16BE(0, this.pos)
    this.buf.writeUInt16BE(codePoint, this.pos + 2)
    this.pos += DDM_HEADER_LENGTH
    return this
  }

  /** Close the innermost open object and write its length. */
  end(): this {
    const start = this.open.pop()
    if (start === undefined) throw new Error('DdmWriter.end() without begin()')
    const length = this.pos - start
    if (length <= DDM_MAX_SHORT_LENGTH) {
      this.buf.writeUInt16BE(length, start)
      return this
    }
    const dataLength = length - DDM_HEADER_LENGTH
    const extra = dataLength <= MAX_4_BYTE_LENGTH ? 4 : 8
    this.ensure(extra)
    const dataStart = start + DDM_HEADER_LENGTH
    this.buf.copyWithin(dataStart + extra, dataStart, this.pos)
    this.buf.writeUInt16BE(DDM_EXTENDED | (DDM_HEADER_LENGTH + extra), start)
    if (extra === 4) this.buf.writeUInt32BE(dataLength, dataStart)
    else this.buf.writeBigUInt64BE(BigInt(dataLength), dataStart)
    this.pos += extra
    return this
  }

  /** A whole object holding `data`. */
  param(codePoint: number, data: Uint8Array): this {
    return this.begin(codePoint).bytes(data).end()
  }

  /** A 1-byte parameter. */
  paramU8(codePoint: number, value: number): this {
    return this.begin(codePoint).u8(value).end()
  }

  /** A 2-byte parameter, such as SVRCOD or a code point value like SECMEC. */
  paramU16(codePoint: number, value: number): this {
    return this.begin(codePoint).u16(value).end()
  }

  /** A 4-byte parameter, such as QRYBLKSZ. */
  paramU32(codePoint: number, value: number): this {
    return this.begin(codePoint).u32(value).end()
  }

  /** An 8-byte parameter, such as QRYINSID. */
  paramU64(codePoint: number, value: bigint): this {
    return this.begin(codePoint).u64(value).end()
  }

  u8(value: number): this {
    this.ensure(1)
    this.buf.writeUInt8(value, this.pos)
    this.pos += 1
    return this
  }

  u16(value: number): this {
    this.ensure(2)
    this.buf.writeUInt16BE(value, this.pos)
    this.pos += 2
    return this
  }

  u32(value: number): this {
    this.ensure(4)
    this.buf.writeUInt32BE(value, this.pos)
    this.pos += 4
    return this
  }

  u64(value: bigint): this {
    this.ensure(8)
    this.buf.writeBigUInt64BE(value, this.pos)
    this.pos += 8
    return this
  }

  bytes(data: Uint8Array): this {
    this.ensure(data.length)
    this.buf.set(data, this.pos)
    this.pos += data.length
    return this
  }

  /** The finished bytes. Every `begin()` must have been closed. */
  finish(): Buffer {
    if (this.open.length > 0)
      throw new Error(`DdmWriter.finish() with ${this.open.length} open objects`)
    return Buffer.from(this.buf.subarray(0, this.pos))
  }

  /**
   * Zero the writer's internal buffer, for commands that carried credentials.
   * The writer is empty afterwards.
   */
  wipe(): void {
    this.buf.fill(0)
    this.pos = 0
    this.open.length = 0
  }

  private ensure(n: number) {
    if (this.pos + n <= this.buf.length) return
    const next = Buffer.allocUnsafe(Math.max(this.pos + n, this.buf.length * 2))
    this.buf.copy(next, 0, 0, this.pos)
    this.buf.fill(0)
    this.buf = next
  }
}

function checkCodePoint(cp: number) {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0xffff) throw new RangeError(`bad code point ${cp}`)
}
