import { describe, expect, it } from 'vitest'
import {
  BINARY_CCSID,
  findCodec,
  getCodec,
  hasCodec,
  isBinaryCcsid,
  knownCcsids,
} from '../../../src/encoding'
import { EncodingError, UnsupportedCcsidError } from '../../../src/errors/encoding-error'

describe('CCSID registry', () => {
  it.each([37, 500, 1047, 819, 850, 912, 915, 923, 1250, 1251, 1252, 1208, 1200, 1202, 13488])(
    'has a codec for %i',
    (ccsid) => {
      const codec = getCodec(ccsid)
      expect(codec.ccsid).toBe(ccsid)
      expect(codec.canEncode).toBe(true)
      expect(hasCodec(ccsid)).toBe(true)
    },
  )

  it('returns the same codec object on every lookup', () => {
    expect(getCodec(500)).toBe(getCodec(500))
  })

  it('lists known CCSIDs in order', () => {
    const known = knownCcsids()
    expect(known).toEqual([...known].sort((a, b) => a - b))
    expect(known).toEqual(
      expect.arrayContaining([37, 500, 1047, 819, 1252, 1208, 1200, 13488, 943]),
    )
  })

  // Multi-byte codecs need ICU's TextDecoder, which official Node and Electron
  // builds ship. Small-ICU builds would only lack those.
  it('every known CCSID resolves in this runtime', () => {
    for (const ccsid of knownCcsids()) expect(findCodec(ccsid), `CCSID ${ccsid}`).toBeDefined()
  })

  it.each([
    [5348, 1252],
    [17584, 13488],
  ])('CCSID %i is an alias of %i', (alias, target) => {
    expect(getCodec(alias)).toBe(getCodec(target))
  })

  it('throws a clear error for an unknown CCSID', () => {
    expect(() => getCodec(4242)).toThrow(UnsupportedCcsidError)
    expect(() => getCodec(4242)).toThrow('unsupported CCSID 4242')
    expect(findCodec(4242)).toBeUndefined()
    expect(hasCodec(4242)).toBe(false)
  })

  it('error carries the CCSID and is an EncodingError', () => {
    let caught: unknown
    try {
      getCodec(4242)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(EncodingError)
    expect(caught).toMatchObject({ name: 'UnsupportedCcsidError', ccsid: 4242 })
  })

  it('treats 65535 as binary, with no codec', () => {
    expect(BINARY_CCSID).toBe(65535)
    expect(isBinaryCcsid(65535)).toBe(true)
    expect(isBinaryCcsid(1208)).toBe(false)
    expect(() => getCodec(65535)).toThrow(/binary data/)
  })
})
