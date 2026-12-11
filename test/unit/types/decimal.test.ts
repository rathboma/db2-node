import { describe, expect, it } from 'vitest'
import {
  decodePacked,
  decodeZoned,
  encodePacked,
  packedLength,
  parseDecimal,
} from '../../../src/types'

const hex = (h: string) => Buffer.from(h.replace(/ /g, ''), 'hex')

describe('packed decimal', () => {
  it.each([
    ['00 00 00 00 00 00 00 00 00 12 34 56 78 90 00 0c', 31, 8, '12345.67890000'],
    ['09 99 99 99 99 99 99 99 99 99 99 99 99 99 99 9c', 31, 8, '9999999999999999999999.99999999'],
    ['00 00 00 09 99 5c', 10, 2, '99.95'],
    ['09 99 99 99 99 9d', 10, 2, '-99999999.99'],
    ['0c', 1, 0, '0'],
    ['0d', 1, 0, '0'],
    ['1f', 1, 1, '0.1'],
    ['00 1b', 3, 0, '-1'],
  ])('decodes %s as DECIMAL(%d, %d) %s', (bytes, p, s, text) => {
    expect(decodePacked(hex(bytes), 0, p, s)).toBe(text)
  })

  it.each([
    [31, 0, '9999999999999999999999999999999'],
    [31, 0, '-9999999999999999999999999999999'],
    [31, 31, '-0.0000000000000000000000000000001'],
    [10, 2, '-12345678.90'],
    [5, 2, '0.00'],
    [4, 1, '-123.4'],
  ])('round-trips DECIMAL(%d, %d) %s', (p, s, text) => {
    const b = encodePacked(text, p, s)
    expect(b).toHaveLength(packedLength(p))
    expect(decodePacked(b, 0, p, s)).toBe(text)
  })

  it('takes numbers, bigints and exponents, padding and truncating the fraction', () => {
    expect(decodePacked(encodePacked(12.5, 9, 2), 0, 9, 2)).toBe('12.50')
    expect(decodePacked(encodePacked(10n ** 20n, 31, 0), 0, 31, 0)).toBe('1' + '0'.repeat(20))
    expect(decodePacked(encodePacked('1.2345e2', 9, 2), 0, 9, 2)).toBe('123.45')
    expect(decodePacked(encodePacked('5e-3', 9, 2), 0, 9, 2)).toBe('0.00')
    expect(decodePacked(encodePacked('-1.999', 9, 2), 0, 9, 2)).toBe('-1.99')
  })

  it('never sends negative zero', () => {
    expect(encodePacked('-0.001', 3, 2)).toEqual(hex('00 0c'))
  })

  it('refuses values that do not fit or are not numbers', () => {
    expect(() => encodePacked('1000', 5, 2)).toThrow(RangeError)
    expect(() => encodePacked(Infinity, 5, 2)).toThrow(RangeError)
    expect(() => encodePacked('1.2.3', 5, 2)).toThrow(TypeError)
    expect(() => encodePacked('', 5, 2)).toThrow(TypeError)
    expect(() => encodePacked(true, 5, 2)).toThrow(TypeError)
  })

  it('rejects bytes that are not digits', () => {
    expect(() => decodePacked(hex('ab 1c'), 0, 3, 0)).toThrow(RangeError)
  })
})

describe('zoned decimal', () => {
  it('decodes digits with the sign in the last zone', () => {
    expect(decodeZoned(hex('f1 f2 d3'), 0, 3, 1)).toBe('-12.3')
    expect(decodeZoned(hex('f0 f0 c5'), 0, 3, 0)).toBe('5')
  })

  it('reads ASCII zones (3 positive, 7 negative)', () => {
    expect(decodeZoned(hex('31 32 73'), 0, 3, 1)).toBe('-12.3')
    expect(decodeZoned(hex('30 34 32'), 0, 3, 0)).toBe('42')
  })
})

describe('parseDecimal', () => {
  it('splits sign, whole and fraction digits exactly', () => {
    expect(parseDecimal('-0012.340')).toEqual({ negative: true, whole: '0012', fraction: '340' })
    expect(parseDecimal('.5')).toEqual({ negative: false, whole: '0', fraction: '5' })
    expect(parseDecimal('1.5E-3')).toEqual({ negative: false, whole: '0', fraction: '0015' })
  })
})
