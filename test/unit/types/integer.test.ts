import { describe, expect, it } from 'vitest'
import {
  decodeBigint,
  decodeInteger,
  decodeSmallint,
  encodeInteger,
  toBoolean,
  toInteger,
} from '../../../src/types'

describe('integers', () => {
  it.each([
    [2, -32768],
    [2, 32767],
    [4, -2147483648],
    [4, 2147483647],
  ] as const)('round-trip %d-byte %d in both byte orders', (size, v) => {
    for (const le of [true, false]) {
      const b = encodeInteger(v, size, le)
      expect(b).toHaveLength(size)
      expect(size === 2 ? decodeSmallint(b, 0, le) : decodeInteger(b, 0, le)).toBe(v)
    }
  })

  it('reads little- and big-endian as the server sends them', () => {
    expect(decodeInteger(Buffer.from('40e20100', 'hex'), 0, true)).toBe(123456)
    expect(decodeInteger(Buffer.from('0001e240', 'hex'), 0, false)).toBe(123456)
  })

  it.each(['-9223372036854775808', '9223372036854775807'])('BIGINT %s in every mode', (v) => {
    for (const le of [true, false]) {
      const b = encodeInteger(v, 8, le)
      expect(decodeBigint(b, 0, le, 'string')).toBe(v)
      expect(decodeBigint(b, 0, le, 'bigint')).toBe(BigInt(v))
      expect(decodeBigint(b, 0, le, 'number')).toBe(Number(v))
    }
  })

  it('accepts numbers, bigints, integer strings and booleans', () => {
    expect(toInteger(5, 4)).toBe(5n)
    expect(toInteger(5n, 4)).toBe(5n)
    expect(toInteger(' -7 ', 4)).toBe(-7n)
    expect(toInteger(true, 2)).toBe(1n)
  })

  it('refuses fractions, junk and out-of-range values', () => {
    expect(() => toInteger(1.5, 4)).toThrow(TypeError)
    expect(() => toInteger('12a', 4)).toThrow(TypeError)
    expect(() => toInteger({}, 4)).toThrow(TypeError)
    expect(() => toInteger(32768, 2)).toThrow(RangeError)
    expect(() => toInteger(2n ** 63n, 8)).toThrow(RangeError)
  })
})

describe('toBoolean', () => {
  it('accepts booleans, 0/1 and common words', () => {
    expect([true, 1, 1n, 'true', 'Y', ' yes ', '1', 't'].map(toBoolean)).toEqual(
      Array(8).fill(true),
    )
    expect([false, 0, 0n, 'false', 'N', 'no', '0', 'F'].map(toBoolean)).toEqual(
      Array(8).fill(false),
    )
  })
  it('refuses anything else instead of guessing', () => {
    for (const v of ['maybe', '', 2, null, {}]) expect(() => toBoolean(v)).toThrow(TypeError)
  })
})
