import { describe, expect, it } from 'vitest'
import { chunkDecoder, getCodec } from '../../../src/encoding'

/** Decode `bytes` cut at every offset in turn, two pieces at a time. */
function everySplit(ccsid: number, bytes: Buffer): string[] {
  const out: string[] = []
  for (let cut = 0; cut <= bytes.length; cut++) {
    const decode = chunkDecoder(getCodec(ccsid))
    out.push(decode(bytes.subarray(0, cut), false) + decode(bytes.subarray(cut), true))
  }
  return out
}

describe('chunkDecoder', () => {
  const text = 'aé☃😀z'
  it('keeps a UTF-8 character cut between pieces', () => {
    for (const s of everySplit(1208, Buffer.from(text, 'utf8'))) expect(s).toBe(text)
  })

  it('keeps UTF-16 code units and pairs cut between pieces', () => {
    const be = Buffer.from(text, 'utf16le').swap16()
    for (const s of everySplit(1200, be)) expect(s).toBe(text)
    for (const s of everySplit(1202, Buffer.from(text, 'utf16le'))) expect(s).toBe(text)
  })

  it('decodes single-byte pages piece by piece', () => {
    const ebcdic = getCodec(37).encode('Grüße')
    for (const s of everySplit(37, ebcdic)) expect(s).toBe('Grüße')
  })

  it('flushes a cut character at the end as U+FFFD', () => {
    const decode = chunkDecoder(getCodec(1208))
    expect(decode(Buffer.from([0xe2, 0x98]), false)).toBe('')
    expect(decode(Buffer.alloc(0), true)).toBe('�')
  })
})
