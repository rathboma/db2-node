import type { Codec } from './codec'
import { asBuffer } from './codec'

// Unicode CCSIDs. IBM's CCSID 1200 and 13488 are big-endian; 1202 is the
// little-endian form of UTF-16. CCSID 13488 is UCS-2, but surrogate pairs are
// passed through unchanged, as Db2 does for UTF-16 data in UCS-2 columns.

export const utf8: Codec = {
  ccsid: 1208,
  name: 'UTF-8',
  canEncode: true,
  decode: (bytes) => asBuffer(bytes).toString('utf8'),
  encode: (text) => Buffer.from(text, 'utf8'),
}

export function createUtf16Codec(ccsid: number, name: string, bigEndian: boolean): Codec {
  return {
    ccsid,
    name,
    canEncode: true,
    decode: (bytes) => (bigEndian ? decodeUtf16be(bytes) : decodeUtf16le(bytes)),
    encode: (text) => {
      const buf = Buffer.from(text, 'utf16le')
      return bigEndian ? buf.swap16() : buf
    },
  }
}

function decodeUtf16le(bytes: Uint8Array): string {
  const even = bytes.length & ~1
  const text = asBuffer(bytes).toString('utf16le', 0, even)
  return even === bytes.length ? text : text + '�'
}

function decodeUtf16be(bytes: Uint8Array): string {
  const even = bytes.length & ~1
  // swap16 works in place, so swap a copy, never the caller's bytes.
  const swapped = Buffer.from(asBuffer(bytes).subarray(0, even)).swap16()
  const text = swapped.toString('utf16le')
  return even === bytes.length ? text : text + '�'
}
