import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../src/encoding'

// Row decoders read cells in place: decode(bytes, start, end) must equal
// decode(bytes.subarray(start, end)) for every codec family.
describe.each([
  [500, 'EBCDIC table'],
  [819, 'latin1'],
  [1252, 'Windows table'],
  [1208, 'UTF-8'],
  [1200, 'UTF-16BE'],
  [1202, 'UTF-16LE'],
  [943, 'multi-byte'],
])('decode range, CCSID %i (%s)', (ccsid) => {
  const codec = getCodec(ccsid)
  const cell = ccsid === 943 ? Buffer.from('836583588367', 'hex') : codec.encode('Héllo')
  const row = Buffer.concat([Buffer.from([1, 2, 3, 4]), cell, Buffer.from([5, 6])])
  const text = codec.decode(cell)

  it('decodes only the given range', () => {
    expect(codec.decode(row, 4, 4 + cell.length)).toBe(text)
  })

  it('decodes to the end when end is omitted', () => {
    expect(codec.decode(cell, 0)).toBe(text)
  })

  it('clamps out-of-range bounds like subarray', () => {
    expect(codec.decode(cell, -5, cell.length + 10)).toBe(text)
    expect(codec.decode(cell, 3, 1)).toBe('')
  })

  it('works on a Uint8Array view with a byte offset', () => {
    const view = new Uint8Array(row.buffer, row.byteOffset + 2, row.length - 2)
    expect(codec.decode(view, 2, 2 + cell.length)).toBe(text)
  })
})
