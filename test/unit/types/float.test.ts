import { describe, expect, it } from 'vitest'
import { decodeDouble, decodeReal, encodeFloat } from '../../../src/types'

describe('REAL and DOUBLE', () => {
  it.each([1.5, -3.4e38, 1.1, 0, Infinity, -Infinity])('REAL %d round-trips', (v) => {
    for (const le of [true, false]) expect(decodeReal(encodeFloat(v, 4, le), 0, le)).toBe(v)
  })

  it('returns REAL as the shortest decimal that reads back the same', () => {
    expect(decodeReal(Buffer.from('cdcc8c3f', 'hex'), 0, true)).toBe(1.1)
    expect(decodeReal(encodeFloat(16777217, 4, true), 0, true)).toBe(16777216)
  })

  it('keeps NaN', () => {
    expect(decodeReal(encodeFloat(NaN, 4, true), 0, true)).toBeNaN()
  })

  it.each([Number.MAX_VALUE, Number.MIN_VALUE, 0.1 + 0.2, -0])('DOUBLE %d round-trips', (v) => {
    for (const le of [true, false]) {
      expect(Object.is(decodeDouble(encodeFloat(v, 8, le), 0, le), v)).toBe(true)
    }
  })

  it('reads the little-endian bytes Db2 sends', () => {
    expect(decodeDouble(Buffer.from('0000000000000240', 'hex'), 0, true)).toBe(2.25)
  })

  it('takes numeric strings and refuses others', () => {
    expect(decodeDouble(encodeFloat('2.5', 8, true), 0, true)).toBe(2.5)
    expect(() => encodeFloat('abc', 8, true)).toThrow(TypeError)
    expect(() => encodeFloat('', 8, true)).toThrow(TypeError)
    expect(() => encodeFloat(1e39, 4, true)).toThrow(RangeError)
  })
})
