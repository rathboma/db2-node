import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../src/encoding'

// Text a CHAR (UTF-8) or GRAPHIC (UTF-16) column must carry unchanged.
const SAMPLES = ['plain ascii', 'café', '日本語テキスト', '中文', '한국어', '😀👍🏽', 'mixed a中😀']

describe('CCSID 1208 (UTF-8)', () => {
  const codec = getCodec(1208)

  it.each(SAMPLES)('round-trips %s', (text) => {
    expect(codec.decode(codec.encode(text))).toBe(text)
  })

  it('encodes multi-byte characters', () => {
    expect(codec.encode('中😀')).toEqualBytes(Buffer.from('e4b8adf09f9880', 'hex'))
  })

  it('decodes invalid sequences to U+FFFD', () => {
    expect(codec.decode(Buffer.from([0x61, 0xff, 0x62]))).toBe('a�b')
  })
})

describe.each([
  [1200, true],
  [13488, true],
  [1202, false],
])('UTF-16 CCSID %i', (ccsid, bigEndian) => {
  const codec = getCodec(ccsid)
  const order = (hex: string) => {
    const buf = Buffer.from(hex, 'hex')
    return bigEndian ? buf : buf.swap16()
  }

  it.each(SAMPLES)('round-trips %s', (text) => {
    expect(codec.decode(codec.encode(text))).toBe(text)
  })

  it('uses the CCSID byte order, with surrogate pairs for emoji', () => {
    expect(codec.encode('A中😀')).toEqualBytes(order('00414e2dd83dde00'))
    expect(codec.decode(order('00414e2dd83dde00'))).toBe('A中😀')
  })

  it('decodes a trailing odd byte as U+FFFD', () => {
    expect(codec.decode(Buffer.concat([order('0041'), Buffer.from([0x00])]))).toBe('A�')
  })

  it('decodes lone surrogates as U+FFFD', () => {
    expect(codec.decode(order('d83d0041'))).toBe('\ufffdA')
    expect(codec.decode(order('0041de00'))).toBe('A\ufffd')
  })

  it('encodes lone surrogates as U+FFFD', () => {
    expect(codec.encode('\ud83dA')).toEqualBytes(order('fffd0041'))
  })

  it('does not modify the input bytes', () => {
    const input = order('00414e2d')
    const copy = Buffer.from(input)
    codec.decode(input)
    expect(input).toEqualBytes(copy)
  })

  it('decodes a Uint8Array view at an offset', () => {
    const backing = new Uint8Array([0xff, ...order('0042')])
    expect(codec.decode(backing.subarray(1))).toBe('B')
  })
})
