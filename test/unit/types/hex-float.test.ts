import { describe, expect, it } from 'vitest'
import { decodeHexFloat, decodeHexReal, encodeHexFloat } from '../../../src/types'

const hex = (h: string) => Buffer.from(h.replace(/ /g, ''), 'hex')

describe('System/370 hexadecimal floating point', () => {
  // Values from IBM's Principles of Operation and the usual HFP examples.
  it.each([
    ['41100000', 1],
    ['c276a000', -118.625],
    ['42640000', 100],
    ['40800000', 0.5],
    ['00000000', 0],
    ['3f100000', 1 / 16 / 16],
  ])('decodes REAL %s as %d', (bytes, value) => {
    expect(decodeHexFloat(hex(bytes), 0, 4)).toBe(value)
    expect(encodeHexFloat(value, 4)).toEqualBytes(hex(bytes))
  })

  it.each([
    ['4110000000000000', 1],
    ['c276a00000000000', -118.625],
    ['401999999999999a', 0.1],
    ['413243f6a8885a30', Math.PI],
  ])('decodes DOUBLE %s as %d', (bytes, value) => {
    expect(decodeHexFloat(hex(bytes), 0, 8)).toBe(value)
    expect(encodeHexFloat(value, 8)).toEqualBytes(hex(bytes))
  })

  it('reads at an offset', () => {
    expect(decodeHexFloat(hex('ff ff 41100000'), 2, 4)).toBe(1)
  })

  it('gives REAL as the shortest decimal with the same bits', () => {
    expect(decodeHexReal(encodeHexFloat(1.1, 4), 0)).toBe(1.1)
    expect(decodeHexReal(encodeHexFloat(-3.14159, 4), 0)).toBe(-3.14159)
    expect(decodeHexReal(encodeHexFloat(123456.7, 4), 0)).toBe(123456.7)
  })

  it('covers the whole HFP range', () => {
    // The largest HFP value has 56 fraction bits and rounds up to 2^252 as a
    // double, which is just past what HFP holds, so it does not encode back.
    const max = decodeHexFloat(hex('7fffffffffffffff'), 0, 8)
    expect(max).toBe(2 ** 252)
    expect(() => encodeHexFloat(max, 8)).toThrow(RangeError)
    expect(encodeHexFloat(2 ** 252 * (1 - 2 ** -53), 8)).toEqualBytes(hex('7ffffffffffffff8'))
    const min = decodeHexFloat(hex('0010000000000000'), 0, 8)
    expect(min).toBe(16 ** -65)
    expect(encodeHexFloat(16 ** -65, 8)).toEqualBytes(hex('0010000000000000'))
  })

  it('round-trips random doubles to within HFP precision', () => {
    let seed = 7
    const next = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1
    for (let i = 0; i < 500; i++) {
      const v = next() * 10 ** Math.round(next() * 60)
      const back = decodeHexFloat(encodeHexFloat(v, 8), 0, 8)
      // 56-bit fraction with up to 3 leading zero bits: at least 53 bits kept.
      expect(back).toBe(v)
    }
  })

  it('rounds the fraction to nearest and carries into the exponent', () => {
    // 0.999999999 does not fit 24 bits: it rounds up to 1.
    expect(encodeHexFloat(0.99999999999, 4)).toEqualBytes(hex('41100000'))
  })

  it('refuses values HFP cannot hold and flushes tiny ones to zero', () => {
    expect(() => encodeHexFloat(Number.NaN, 8)).toThrow(RangeError)
    expect(() => encodeHexFloat(Infinity, 8)).toThrow(RangeError)
    expect(() => encodeHexFloat(1e77, 8)).toThrow(RangeError)
    expect(encodeHexFloat(1e-80, 8)).toEqualBytes(hex('0000000000000000'))
    expect(encodeHexFloat(-1e-80, 4)).toEqualBytes(hex('80000000'))
  })
})
