import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../src/encoding'

const EBCDIC = [37, 500, 1047] as const
const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, b) => b)
// Every printable Latin-1 character: these three code pages cover all of them.
const PRINTABLE = Array.from({ length: 0x100 }, (_, c) => String.fromCharCode(c))
  .filter((ch) => /[\x20-\x7e\xa0-\xff]/.test(ch))
  .join('')

describe.each(EBCDIC)('EBCDIC CCSID %i', (ccsid) => {
  const codec = getCodec(ccsid)

  it('maps letters, digits and space to the invariant EBCDIC positions', () => {
    expect(codec.encode('AZaz09 .')).toEqualBytes(
      Buffer.from([0xc1, 0xe9, 0x81, 0xa9, 0xf0, 0xf9, 0x40, 0x4b]),
    )
    expect(codec.decode(Buffer.from([0xc8, 0x85, 0x93, 0x93, 0x96]))).toBe('Hello')
  })

  it('round-trips every byte', () => {
    expect(codec.encode(codec.decode(ALL_BYTES))).toEqualBytes(Buffer.from(ALL_BYTES))
  })

  it('round-trips every printable Latin-1 character', () => {
    expect(codec.decode(codec.encode(PRINTABLE))).toBe(PRINTABLE)
  })

  it('substitutes 0x3F for characters outside the code page', () => {
    expect(codec.encode('a€b')).toEqualBytes(Buffer.from([0x81, 0x3f, 0x82]))
  })

  it('substitutes one byte for a character outside the BMP', () => {
    expect(codec.encode('a😀b')).toEqualBytes(Buffer.from([0x81, 0x3f, 0x82]))
  })

  it('substitutes a lone surrogate', () => {
    expect(codec.encode('\ud83d')).toEqualBytes(Buffer.from([0x3f]))
  })

  it('handles empty input and subarray views', () => {
    expect(codec.decode(new Uint8Array())).toBe('')
    expect(codec.encode('')).toHaveLength(0)
    const view = Buffer.from([0x00, 0xc1, 0xc2, 0x00]).subarray(1, 3)
    expect(codec.decode(view)).toBe('AB')
  })

  it('decodes values larger than one internal chunk', () => {
    const big = Buffer.alloc(10_000, 0xc1)
    expect(codec.decode(big)).toBe('A'.repeat(10_000))
  })
})

describe('EBCDIC variant differences', () => {
  // Positions from IBM's published CCSID 37, 500 and 1047 code pages.
  it.each([
    [37, '[]^¬|!', [0xba, 0xbb, 0xb0, 0x5f, 0x4f, 0x5a]],
    [500, '[]^¬|!', [0x4a, 0x5a, 0x5f, 0xba, 0xbb, 0x4f]],
    [1047, '[]^¬|!', [0xad, 0xbd, 0x5f, 0xb0, 0x4f, 0x5a]],
  ])('CCSID %i places brackets and symbols correctly', (ccsid, text, bytes) => {
    expect(getCodec(ccsid).encode(text)).toEqualBytes(Buffer.from(bytes))
  })

  it.each(EBCDIC)('CCSID %i keeps NL at 0x15 and LF at 0x25', (ccsid) => {
    expect(getCodec(ccsid).decode(Buffer.from([0x15, 0x25]))).toBe('\u0085\n')
  })

  it('encodes the driver name the way the trace example shows (CCSID 500)', () => {
    // EXCSAT trace: EXTNAM 84 82 f2 95 96 84 85
    expect(getCodec(500).encode('db2node')).toEqualBytes(
      Buffer.from([0x84, 0x82, 0xf2, 0x95, 0x96, 0x84, 0x85]),
    )
  })
})
