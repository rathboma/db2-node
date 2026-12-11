import { Db2ProtocolError } from '../../errors'
import type { Codec } from '../../encoding'

/**
 * The data ends before a field does. A Db2ProtocolError, so a reply that is
 * cut short fails as one, while row decoders catch it to wait for the next
 * query block.
 */
export class TruncatedDataError extends Db2ProtocolError {}

/**
 * Sequential reader for the FD:OCA fields of DRDA SQL structures (SQLCA,
 * SQLDA): integers in the server's byte order, fixed and varying strings.
 */
export class SqlFieldReader {
  private readonly view: DataView

  constructor(
    private readonly data: Uint8Array,
    public pos: number,
    private readonly options: { littleEndian: boolean; codec: Codec },
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  }

  /** Bytes left after the current position. */
  get remaining(): number {
    return this.data.length - this.pos
  }

  private need(n: number) {
    if (this.pos + n > this.data.length) {
      throw new TruncatedDataError(
        `SQL structure ends early: needs ${n} bytes, ${this.data.length - this.pos} left`,
        { offset: this.pos },
      )
    }
  }

  skip(n: number): void {
    this.need(n)
    this.pos += n
  }

  u8(): number {
    this.need(1)
    return this.data[this.pos++]!
  }

  /** A null indicator: true when the group that follows is present (not X'80'-X'FF'). */
  present(): boolean {
    return this.u8() < 0x80
  }

  i16(): number {
    this.need(2)
    const v = this.view.getInt16(this.pos, this.options.littleEndian)
    this.pos += 2
    return v
  }

  /** A 2-byte big-endian unsigned field, such as SQLCCSID. */
  u16be(): number {
    this.need(2)
    const v = this.view.getUint16(this.pos, false)
    this.pos += 2
    return v
  }

  i32(): number {
    this.need(4)
    const v = this.view.getInt32(this.pos, this.options.littleEndian)
    this.pos += 4
    return v
  }

  i64(): bigint {
    this.need(8)
    const v = this.view.getBigInt64(this.pos, this.options.littleEndian)
    this.pos += 8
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

  /** A VCM then a VCS, the mixed and single-byte forms of one name: whichever is set. */
  name(mixed: Codec): string {
    const m = mixed.decode(this.varbytes())
    const s = this.varchars()
    return m || s
  }
}
