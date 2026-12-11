import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../src/encoding'
import { UnsupportedCcsidError } from '../../../src/errors/encoding-error'

describe('multi-byte CCSIDs (decode only)', () => {
  it.each([
    [943, '83658358836720', 'テスト '],
    [941, '93fa967b', '日本'],
    [954, 'c6fccbdc', '日本'],
    [1386, 'd6d0cec4', '中文'],
    [1383, 'd6d0cec4', '中文'],
    [5488, 'd6d0cec4', '中文'],
    [970, 'c7d1b1b9', '한국'],
    [1363, 'c7d1b1b9', '한국'],
    [950, 'a4a4a4e5', '中文'],
    [1370, 'a4a4a4e5', '中文'],
  ])('CCSID %i decodes %s', (ccsid, hex, text) => {
    expect(getCodec(ccsid).decode(Buffer.from(hex, 'hex'))).toBe(text)
  })

  it('decodes mixed single- and double-byte data', () => {
    expect(getCodec(943).decode(Buffer.from('41836542', 'hex'))).toBe('AテB')
  })

  it('decodes GB 18030 four-byte sequences', () => {
    expect(getCodec(5488).decode(Buffer.from('9439fc36', 'hex'))).toBe('😀')
  })

  it('decodes invalid sequences to U+FFFD', () => {
    expect(getCodec(943).decode(Buffer.from([0x41, 0x83]))).toBe('A�')
  })

  it('refuses to encode', () => {
    const codec = getCodec(943)
    expect(codec.canEncode).toBe(false)
    expect(() => codec.encode('テスト')).toThrow(UnsupportedCcsidError)
    try {
      codec.encode('x')
    } catch (err) {
      expect(err).toMatchObject({ ccsid: 943, operation: 'encode' })
      expect((err as Error).message).toMatch(/cannot encode CCSID 943/)
    }
  })
})
