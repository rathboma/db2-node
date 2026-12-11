import { TextDecoder } from 'node:util'
import type { Codec } from './codec'
import { asBuffer, clampRange } from './codec'

// Unicode CCSIDs. IBM's CCSID 1200 and 13488 are big-endian; 1202 is the
// little-endian form of UTF-16. CCSID 13488 is UCS-2, but surrogate pairs are
// passed through, as Db2 does for UTF-16 data in UCS-2 columns.

export const utf8: Codec = {
  ccsid: 1208,
  name: 'UTF-8',
  canEncode: true,
  decode: (bytes, start, end) => {
    const [s, e] = clampRange(bytes.length, start, end)
    return asBuffer(bytes, s, e).toString('utf8')
  },
  // Buffer.from already writes lone surrogates as U+FFFD (EF BF BD).
  encode: (text) => Buffer.from(text, 'utf8'),
}

export function createUtf16Codec(ccsid: number, name: string, bigEndian: boolean): Codec {
  const decoder = utf16Decoder(bigEndian)
  return {
    ccsid,
    name,
    canEncode: true,
    decode: (bytes, start, end) => {
      const [s, e] = clampRange(bytes.length, start, end)
      return decoder(asBuffer(bytes, s, e))
    },
    encode: (text) => {
      const buf = Buffer.from(text.toWellFormed(), 'utf16le')
      return bigEndian ? buf.swap16() : buf
    },
  }
}

// TextDecoder replaces lone surrogates and a trailing odd byte with U+FFFD.
// utf-16le is always available; utf-16be needs ICU, so fall back to swapping
// a copy (never the caller's bytes, since swap16 works in place).
function utf16Decoder(bigEndian: boolean): (bytes: Buffer) => string {
  const le = new TextDecoder('utf-16le')
  if (!bigEndian) return (bytes) => le.decode(bytes)
  try {
    const be = new TextDecoder('utf-16be')
    return (bytes) => be.decode(bytes)
  } catch {
    return (bytes) => {
      const even = bytes.length & ~1
      const swapped = Buffer.from(bytes.subarray(0, even)).swap16()
      return le.decode(swapped) + (even === bytes.length ? '' : '�')
    }
  }
}
