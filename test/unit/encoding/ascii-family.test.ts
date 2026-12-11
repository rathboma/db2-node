import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../src/encoding'

const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, b) => b)

describe('CCSID 819 (ISO 8859-1)', () => {
  const codec = getCodec(819)

  it('maps each byte to the same code point', () => {
    expect(codec.decode(ALL_BYTES)).toBe(Buffer.from(ALL_BYTES).toString('latin1'))
    expect(codec.encode('café')).toEqualBytes(Buffer.from([0x63, 0x61, 0x66, 0xe9]))
  })

  it('substitutes 0x1A for characters above U+00FF', () => {
    expect(codec.encode('a€中😀')).toEqualBytes(Buffer.from([0x61, 0x1a, 0x1a, 0x1a]))
  })
})

describe('CCSID 1252 (Windows Latin-1)', () => {
  const codec = getCodec(1252)

  it('decodes the 0x80-0x9F block as Windows punctuation', () => {
    expect(codec.decode(Buffer.from([0x80, 0x93, 0x94, 0x96, 0x99]))).toBe('€“”–™')
  })

  it('maps bytes Windows leaves undefined to C1 controls', () => {
    expect(codec.decode(Buffer.from([0x81, 0x8d, 0x8f, 0x90, 0x9d]))).toBe(
      '\u0081\u008d\u008f\u0090\u009d',
    )
  })

  it('round-trips every byte', () => {
    expect(codec.encode(codec.decode(ALL_BYTES))).toEqualBytes(Buffer.from(ALL_BYTES))
  })

  it('encodes the euro sign and substitutes unknown characters', () => {
    expect(codec.encode('€5 中')).toEqualBytes(Buffer.from([0x80, 0x35, 0x20, 0x1a]))
  })
})
