import { describe, expect, it } from 'vitest'
import { decodeDecfloat, encodeDecfloat, toScientificString } from '../../../src/types'
import { DECLET_TO_NUMBER, NUMBER_TO_DECLET } from '../../../src/types/dpd'

const hex = (h: string) => Buffer.from(h.replace(/ /g, ''), 'hex')

describe('densely packed decimal', () => {
  it('encodes and decodes every 3-digit group', () => {
    for (let n = 0; n < 1000; n++) expect(DECLET_TO_NUMBER[NUMBER_TO_DECLET[n]!]).toBe(n)
  })
  it('matches IEEE 754 examples', () => {
    expect(NUMBER_TO_DECLET[0]).toBe(0)
    expect(NUMBER_TO_DECLET[9]).toBe(0b0000001001)
    expect(NUMBER_TO_DECLET[999]).toBe(0b0011111111)
  })
  it('decodes non-canonical declets to valid digits', () => {
    expect(DECLET_TO_NUMBER[0b1111111111]).toBe(999)
  })
})

describe('DECFLOAT', () => {
  // Bytes as Db2 11.5 sends them (big-endian, also with TYPDEFNAM QTDSQLX86).
  it.each([
    ['22 34 00 00 00 00 00 11', '1.1'],
    ['77 fc ff 3f cf f3 fc ff', '9.999999999999999E+384'],
    ['2d ff cc 1a eb 53 b3 fb b4 e2 62 d0 da b5 e6 83', '3.141592653589793238462643383279503'],
    [
      'f7 ff cf f3 fc ff 3f cf f3 fc ff 3f cf f3 fc ff',
      '-9.999999999999999999999999999999999E+6144',
    ],
  ])('decodes %s as %s', (bytes, text) => {
    const b = hex(bytes)
    expect(decodeDecfloat(b, 0, b.length)).toBe(text)
    expect(encodeDecfloat(text, b.length as 8 | 16)).toEqual(b)
  })

  it.each([
    '0',
    '-0',
    '1E+3',
    '1.23E-8',
    '0.000001',
    '1E-7',
    '1234.5000',
    '-12345678.90',
    '1E-398',
    '0E-398',
    'NaN',
    '-NaN',
    'SNaN',
    'Infinity',
    '-Infinity',
    '9.999999999999999E+384',
  ])('round-trips DECFLOAT(16) %s', (text) => {
    expect(decodeDecfloat(encodeDecfloat(text, 8), 0, 8)).toBe(text)
  })

  it.each(['1E-6176', '0E-6176', '-SNaN', '1.000000000000000000000000000000000E+6144'])(
    'round-trips DECFLOAT(34) %s',
    (text) => {
      expect(decodeDecfloat(encodeDecfloat(text, 16), 0, 16)).toBe(text)
    },
  )

  it('rounds half-even to the precision', () => {
    const round = (s: string) => decodeDecfloat(encodeDecfloat(s, 8), 0, 8)
    expect(round('1.23456789012345650')).toBe('1.234567890123456')
    expect(round('1.23456789012345750')).toBe('1.234567890123458')
    expect(round('1.234567890123456501')).toBe('1.234567890123457')
    expect(round('9999999999999999.5')).toBe('1.000000000000000E+16')
  })

  it('folds large exponents down and refuses overflow', () => {
    expect(decodeDecfloat(encodeDecfloat('1E+384', 8), 0, 8)).toBe('1.000000000000000E+384')
    expect(() => encodeDecfloat('1E+385', 8)).toThrow(RangeError)
  })

  it('takes numbers and bigints', () => {
    expect(decodeDecfloat(encodeDecfloat(0.1, 8), 0, 8)).toBe('0.1')
    expect(decodeDecfloat(encodeDecfloat(-0, 8), 0, 8)).toBe('-0')
    expect(decodeDecfloat(encodeDecfloat(NaN, 8), 0, 8)).toBe('NaN')
    expect(decodeDecfloat(encodeDecfloat(-Infinity, 16), 0, 16)).toBe('-Infinity')
    expect(decodeDecfloat(encodeDecfloat(12n, 16), 0, 16)).toBe('12')
  })

  it('refuses other input', () => {
    expect(() => encodeDecfloat('1e', 8)).toThrow(TypeError)
    expect(() => encodeDecfloat({}, 8)).toThrow(TypeError)
    expect(() => decodeDecfloat(Buffer.alloc(4), 0, 4)).toThrow(RangeError)
  })

  it('formats like Db2 and the General Decimal Arithmetic spec', () => {
    expect(toScientificString('123', 0)).toBe('123')
    expect(toScientificString('123', -1)).toBe('12.3')
    expect(toScientificString('123', -5)).toBe('0.00123')
    expect(toScientificString('123', -10)).toBe('1.23E-8')
    expect(toScientificString('123', 1)).toBe('1.23E+3')
  })
})
