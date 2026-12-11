import { describe, expect, it } from 'vitest'
import { formatCodePoint, hexDump, toAscii, toHex } from '../../../src/trace'

describe('hex helpers', () => {
  it('formats bytes as spaced hex', () => {
    expect(toHex(Buffer.from([0, 0xd0, 0x41]))).toBe('00 d0 41')
  })

  it('shows printable ascii and dots for the rest', () => {
    expect(toAscii(Buffer.from('Hi\n\x00~', 'latin1'))).toBe('Hi..~')
  })

  it('formats code points like the DDM spec', () => {
    expect(formatCodePoint(0x1041)).toBe("X'1041'")
    expect(formatCodePoint(0x2f)).toBe("X'002F'")
  })

  it('dumps lines with addresses and an ascii column', () => {
    const lines = hexDump(Buffer.from('ABCDEFGHIJKLMNOPQR'), { baseOffset: 0x20 })
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(
      '0020  41 42 43 44 45 46 47 48 49 4a 4b 4c 4d 4e 4f 50  |ABCDEFGHIJKLMNOP|',
    )
    expect(lines[1]).toMatch(new RegExp(`^0030  51 52${' '.repeat(44)}\\|QR\\|$`))
  })
})
