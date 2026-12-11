import { describe, expect, it } from 'vitest'
import { SqlType, sqlTypeName, sqlTypeNullable, toBytes, toText, typed } from '../../../src/types'

describe('SQL type names', () => {
  it.each([
    [SqlType.FLOAT, 4, 0, 'REAL'],
    [SqlType.FLOAT + 1, 8, 0, 'DOUBLE'],
    [SqlType.CHAR, 8, 0, 'CHARACTER FOR BIT DATA'],
    [SqlType.VARCHAR + 1, 8, 1208, 'VARCHAR'],
    [SqlType.LONG_VARCHAR, 10, 65535, 'LONG VARCHAR FOR BIT DATA'],
    [SqlType.DECFLOAT, 16, 0, 'DECFLOAT'],
    [SqlType.BOOLEAN, 1, 0, 'BOOLEAN'],
    [9999, 1, 0, 'SQLTYPE 9999'],
  ])('%d (length %d, CCSID %d) is %s', (type, length, ccsid, name) => {
    expect(sqlTypeName(type, length, ccsid)).toBe(name)
  })

  it('reads nullability from the low bit', () => {
    expect(sqlTypeNullable(497)).toBe(true)
    expect(sqlTypeNullable(496)).toBe(false)
  })
})

describe('parameter helpers', () => {
  it('converts binary and text values', () => {
    expect(toBytes(new Uint8Array([1, 2]))).toEqual(Buffer.from([1, 2]))
    expect(toBytes(new Uint8Array([1, 2]).buffer)).toEqual(Buffer.from([1, 2]))
    expect(() => toBytes('ab')).toThrow(TypeError)
    expect(toText(12n)).toBe('12')
    expect(() => toText(null)).toThrow(TypeError)
  })

  it('typed() wraps a value with its type', () => {
    const p = typed('DECIMAL', '1.5', { precision: 5 })
    expect([p.type, p.value, p.options.precision]).toEqual(['DECIMAL', '1.5', 5])
  })
})
