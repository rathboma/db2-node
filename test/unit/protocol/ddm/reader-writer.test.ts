import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../../src/errors'
import {
  CP,
  DdmReader,
  DdmWriter,
  parameterMap,
  readDdmObject,
  readDdmObjects,
  readParameters,
  readU16,
  readU32,
  readU64,
  readU8,
  requireParameter,
} from '../../../../src/protocol/ddm'
import { decodeDss } from '../../../../src/protocol/dss'
import { hex } from '../../../helpers/ddm-build'
import { loadHexFixture } from '../../../helpers/hex-fixtures'

const extnam = hex('84 82 f2 95 96 84 85')

function excsat(): Buffer {
  const w = new DdmWriter().begin(CP.EXCSAT).param(CP.EXTNAM, extnam).begin(CP.MGRLVLLS)
  for (const [mgr, level] of [
    [CP.AGENT, 7],
    [CP.SQLAM, 7],
    [CP.RDB, 7],
    [CP.SECMGR, 7],
    [CP.CMNTCPIP, 5],
  ] as const) {
    w.u16(mgr).u16(level)
  }
  return w.end().end().finish()
}

describe('DdmWriter', () => {
  it('builds the EXCSAT in the fixture byte for byte', () => {
    const fixture = decodeDss(loadHexFixture('examples/excsat.hex', 'send')).payload
    expect(excsat()).toEqualBytes(fixture)
  })

  it('writes scalar parameters big-endian', () => {
    const out = new DdmWriter()
      .paramU8(0x0001, 0xab)
      .paramU16(CP.SVRCOD, 8)
      .paramU32(CP.QRYBLKSZ, 0x00010000)
      .paramU64(CP.QRYINSID, 0x0102030405060708n)
      .finish()
    expect(out).toEqualBytes(
      hex(`00 05 00 01 ab   00 06 11 49 00 08   00 08 21 14 00 01 00 00
           00 0c 21 5b 01 02 03 04 05 06 07 08`),
    )
  })

  it('uses a 4-byte extended length above 32767 bytes, shifting nested data', () => {
    const data = Buffer.alloc(40_000, 0x5a)
    const out = new DdmWriter().begin(CP.QRYDTA).param(CP.EXTDTA, data).end().finish()
    // Outer: LL X'8008', CP, 4-byte length; inner the same.
    expect(out.subarray(0, 8)).toEqualBytes(hex('80 08 24 1b 00 00 9c 48'))
    expect(out.subarray(8, 16)).toEqualBytes(hex('80 08 14 6c 00 00 9c 40'))
    const [outer] = readDdmObjects(out)
    const [inner] = readParameters(outer!)
    expect(inner!.codePoint).toBe(CP.EXTDTA)
    expect(Buffer.from(inner!.data).equals(data)).toBe(true)
    expect(inner!.dataOffset).toBe(16)
  })

  it('keeps short lengths up to exactly 32767 bytes', () => {
    const out = new DdmWriter().param(CP.QRYDTA, Buffer.alloc(32767 - 4)).finish()
    expect(out.readUInt16BE(0)).toBe(0x7fff)
    const ext = new DdmWriter().param(CP.QRYDTA, Buffer.alloc(32767 - 3)).finish()
    expect(ext.readUInt16BE(0)).toBe(0x8008)
    expect(readDdmObjects(ext)[0]!.data.length).toBe(32764)
  })

  it('checks begin/end balance and code points', () => {
    expect(() => new DdmWriter().end()).toThrow(/without begin/)
    expect(() => new DdmWriter().begin(1).finish()).toThrow(/open objects/)
    expect(() => new DdmWriter().begin(0x10000)).toThrow(RangeError)
  })
})

describe('DdmReader', () => {
  it('reads nested parameters with offsets', () => {
    const buf = excsat()
    const reader = new DdmReader(buf, 6)
    expect(reader.peekCodePoint()).toBe(CP.EXCSAT)
    const top = reader.next()
    expect(reader.done).toBe(true)
    expect(reader.peekCodePoint()).toBeUndefined()
    expect(top).toMatchObject({ codePoint: CP.EXCSAT, offset: 6, dataOffset: 10, length: 39 })
    const params = parameterMap(top)
    expect([...params.keys()]).toEqual([CP.EXTNAM, CP.MGRLVLLS])
    expect(requireParameter(params, CP.EXTNAM, top).data).toEqualBytes(extnam)
    expect(params.get(CP.MGRLVLLS)!.offset).toBe(6 + 4 + 11)
  })

  it('reads 4, 6 and 8 byte extended lengths', () => {
    for (const [ll, len] of [
      ['80 08', '00 00 00 03'],
      ['80 0a', '00 00 00 00 00 03'],
      ['80 0c', '00 00 00 00 00 00 00 03'],
    ]) {
      const obj = readDdmObject(hex(`${ll} 14 6c ${len} aa bb cc`), 0)
      expect(obj.data).toEqualBytes(hex('aa bb cc'))
    }
  })

  it("reads a streamed object (X'8004') to the end of its parent", () => {
    const objs = readDdmObjects(hex('00 05 11 49 08   80 04 14 6c aa bb cc'))
    expect(objs[1]!.data).toEqualBytes(hex('aa bb cc'))
  })

  it.each([
    ['a short header', '00 04 10'],
    ['LL below 4', '00 03 10 41'],
    ['LL past the end', '00 08 10 41 00'],
    ['a bad extended length size', '80 06 10 41 00 00'],
    ['a cut-off extended length', '80 08 10 41 00 00'],
    ['an extended length past the end', '80 08 10 41 00 00 00 09 00'],
    ['an unsafe 8-byte length', '80 0c 10 41 ff ff ff ff ff ff ff ff'],
  ])('rejects %s', (_name, bytes) => {
    expect(() => readDdmObjects(hex(bytes))).toThrow(Db2ProtocolError)
  })

  it('names the code point in errors once names are known', () => {
    expect(() => readDdmObjects(hex('00 08 10 41 00'), 100)).toThrow(/X'1041'.* at offset 100/)
  })
})

describe('scalar readers', () => {
  const obj = (bytes: string) => readDdmObjects(hex(bytes))[0]!

  it('reads fixed-size integers', () => {
    expect(readU8(obj('00 05 00 01 ff'))).toBe(255)
    expect(readU16(obj('00 06 11 49 00 08'))).toBe(8)
    expect(readU32(obj('00 08 21 14 ff ff ff ff'))).toBe(0xffffffff)
    expect(readU64(obj('00 0c 21 5b ff ff ff ff ff ff ff fe'))).toBe(0xfffffffffffffffen)
  })

  it('rejects the wrong size', () => {
    expect(() => readU16(obj('00 05 11 49 08'))).toThrow(/should have 2 data bytes, has 1/)
  })

  it('rejects duplicate and missing parameters', () => {
    const dup = obj('00 0e 10 41  00 05 11 49 08  00 05 11 49 08')
    expect(() => parameterMap(dup)).toThrow(/repeats/)
    const one = obj('00 09 10 41  00 05 11 49 08')
    expect(() => requireParameter(parameterMap(one), CP.EXTNAM, one)).toThrow(/missing required/)
  })
})
