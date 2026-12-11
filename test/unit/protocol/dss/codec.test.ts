import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../../src/errors'
import { DssType, decodeDss, decodeDssFrames, encodeDss } from '../../../../src/protocol/dss'
import { dss, hex } from '../../../helpers/ddm-build'
import { loadHexFixture } from '../../../helpers/hex-fixtures'

const payload = hex('00 05 11 49 08')
const types = [1, 2, 3, 4, 5] as const

describe('encodeDss / decodeDss', () => {
  it('round-trips every DSS type and flag combination', () => {
    for (const type of types) {
      for (const chained of [false, true]) {
        for (const continueOnError of chained ? [false, true] : [false]) {
          for (const sameCorrelator of chained ? [false, true] : [false]) {
            const fields = { type, correlationId: 0x1234, chained, continueOnError, sameCorrelator }
            const decoded = decodeDss(encodeDss(fields, payload))
            expect(decoded).toMatchObject({ ...fields, segmented: false, offset: 0 })
            expect(decoded.payload).toEqualBytes(payload)
          }
        }
      }
    }
  })

  it('writes the header bytes from the DDM reference', () => {
    const out = encodeDss(
      { type: DssType.REQUEST, correlationId: 1, chained: true, sameCorrelator: true },
      payload,
    )
    expect(out).toEqualBytes(hex('00 0b d0 51 00 01 00 05 11 49 08'))
    expect(
      encodeDss(
        { type: DssType.OBJECT, correlationId: 2, chained: true, continueOnError: true },
        payload,
      ),
    ).toEqualBytes(hex('00 0b d0 63 00 02 00 05 11 49 08'))
  })

  it('matches the test helper and the excsat fixture', () => {
    const fixture = loadHexFixture('examples/excsat.hex', 'send')
    const decoded = decodeDss(fixture)
    expect(decoded).toMatchObject({ type: DssType.REQUEST, correlationId: 1, chained: false })
    expect(encodeDss({ type: 1, correlationId: 1 }, decoded.payload)).toEqualBytes(fixture)
    expect(encodeDss({ type: 2, correlationId: 9, chained: true }, payload)).toEqualBytes(
      dss(payload, { type: 2, correlationId: 9, chained: true }),
    )
  })

  it('refuses flags that need chaining on an unchained DSS', () => {
    expect(() => encodeDss({ type: 1, correlationId: 1, sameCorrelator: true }, payload)).toThrow(
      RangeError,
    )
    expect(() => encodeDss({ type: 1, correlationId: 1, continueOnError: true }, payload)).toThrow(
      RangeError,
    )
  })

  it('refuses bad types and correlation ids', () => {
    expect(() => encodeDss({ type: 6 as never, correlationId: 1 }, payload)).toThrow(/type 6/)
    expect(() => encodeDss({ type: 1, correlationId: 0x10000 }, payload)).toThrow(/correlation/)
    expect(() => encodeDss({ type: 1, correlationId: 1.5 }, payload)).toThrow(/correlation/)
  })

  it('decodes an unknown DSS type as a protocol error', () => {
    expect(() => decodeDss(hex('00 06 d0 07 00 01'))).toThrow(Db2ProtocolError)
    expect(() => decodeDss(hex('00 06 d0 00 00 01'))).toThrow(/unknown DSS type 0/)
  })

  it('rejects the reserved format bit', () => {
    expect(() => decodeDss(hex('00 06 d0 81 00 01'))).toThrow(/reserved/)
  })

  it('decodes an incomplete DSS as a protocol error', () => {
    expect(() => decodeDss(hex('00 0a d0 01 00 01 00'))).toThrow(/incomplete DSS/)
  })

  it('decodes several frames from one buffer', () => {
    const a = encodeDss({ type: 2, correlationId: 1, chained: true }, payload)
    const b = encodeDss({ type: 3, correlationId: 1 }, hex('00 04 24 08'))
    const frames = decodeDssFrames(Buffer.concat([a, b]))
    expect(frames.map((f) => [f.type, f.offset, f.wireLength])).toEqual([
      [2, 0, a.length],
      [3, a.length, b.length],
    ])
  })
})

describe('DSS continuation', () => {
  const sized = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7) % 256))

  it('round-trips a 1 MB object through segmentation', () => {
    const data = sized(1024 * 1024)
    const wire = encodeDss({ type: DssType.OBJECT, correlationId: 3 }, data)
    expect(wire.readUInt16BE(0)).toBe(0xffff)
    const decoded = decodeDss(wire)
    expect(decoded.segmented).toBe(true)
    expect(decoded.wireLength).toBe(wire.length)
    expect(Buffer.from(decoded.payload).equals(data)).toBe(true)
  })

  it('does not segment a DSS that exactly fills one segment', () => {
    const wire = encodeDss({ type: 3, correlationId: 1 }, sized(32767 - 6))
    expect(wire.length).toBe(32767)
    expect(wire.readUInt16BE(0)).toBe(32767)
    expect(decodeDss(wire).segmented).toBe(false)
  })

  it('segments one byte over a single segment', () => {
    const data = sized(32767 - 6 + 1)
    const wire = encodeDss({ type: 3, correlationId: 1 }, data)
    expect(wire.length).toBe(32767 + 3)
    expect(wire.readUInt16BE(32767)).toBe(3)
    expect(Buffer.from(decodeDss(wire).payload).equals(data)).toBe(true)
  })

  it('marks every full continuation segment as continued', () => {
    const data = sized(32761 + 32765 * 2)
    const wire = encodeDss({ type: 3, correlationId: 1 }, data)
    expect(wire.readUInt16BE(32767)).toBe(0xffff)
    expect(wire.readUInt16BE(32767 * 2)).toBe(0x7fff)
    expect(wire.length).toBe(32767 * 3)
    expect(Buffer.from(decodeDss(wire).payload).equals(data)).toBe(true)
  })

  it('decodes continuation segments shorter than the maximum', () => {
    // Servers may cut segments anywhere; build one with short segments by hand.
    const wire = hex('80 08 d0 03 00 01 00 07   80 04 24 1b   00 05 aa bb cc')
    const decoded = decodeDss(wire)
    expect(decoded.payload).toEqualBytes(hex('00 07 24 1b aa bb cc'))
  })
})
