import { describe, expect, it } from 'vitest'
import {
  CODE_POINT_NAMES,
  CP,
  Commands,
  Managers,
  Objects,
  Params,
  Replies,
  codePointName,
} from '../../../../src/protocol/ddm'
import { describeCodePoint, registerCodePointNames } from '../../../../src/trace'
import { SECRET_NAMES } from '../../../../src/trace/secrets'

const areas = { Commands, Replies, Objects, Params, Managers }

describe('code point registry', () => {
  it('defines every name and value once across all areas', () => {
    const names = new Map<string, string>()
    const values = new Map<number, string>()
    for (const [area, entries] of Object.entries(areas)) {
      for (const [name, value] of Object.entries(entries)) {
        expect(names.get(name), `${name} in ${area} and ${names.get(name)}`).toBeUndefined()
        expect(
          values.get(value),
          `X'${value.toString(16)}' (${name}) also ${values.get(value)}`,
        ).toBeUndefined()
        names.set(name, area)
        values.set(value, name)
      }
    }
    expect(Object.keys(CP)).toHaveLength(names.size)
    expect(CODE_POINT_NAMES.size).toBe(values.size)
  })

  it('has well-known values', () => {
    expect(CP.EXCSAT).toBe(0x1041)
    expect(CP.ACCRDBRM).toBe(0x2201)
    expect(CP.QRYDTA).toBe(0x241b)
    expect(CP.SECMEC).toBe(0x11a2)
    expect(CP.TYPDEFNAM).toBe(0x002f)
    expect(codePointName(0x2213)).toBe('SQLERRRM')
    expect(codePointName(0x9999)).toBeUndefined()
  })

  it('uses the names trace already knows for secret code points', () => {
    for (const [cp, name] of Object.entries(SECRET_NAMES))
      expect(codePointName(Number(cp))).toBe(name)
  })

  it('plugs into trace through registerCodePointNames', () => {
    registerCodePointNames(CODE_POINT_NAMES)
    expect(describeCodePoint(0x200a)).toBe("EXCSQLIMM (X'200A')")
  })
})
