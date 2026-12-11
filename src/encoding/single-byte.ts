import type { Codec } from './codec'
import { asBuffer, clampRange } from './codec'
import type { CodePageTable } from './tables/table'

/**
 * Codec for a single-byte code page (EBCDIC 37/500/1047, ISO 8859, Windows
 * and PC code pages). Decoding translates bytes into UTF-16LE in one scratch
 * buffer and lets Node turn that into a string, which keeps large result sets
 * fast. Encoding uses a 64 KB reverse table indexed by UTF-16 code unit.
 */
export function createSingleByteCodec(page: CodePageTable): Codec {
  const { ccsid, name, table, substitute } = page
  if (table.length !== 256) throw new Error(`CCSID ${ccsid}: table must have 256 entries`)
  const units = Uint16Array.from({ length: 256 }, (_, b) => table.charCodeAt(b))
  const reverse = new Uint8Array(0x10000).fill(substitute)
  for (let b = 255; b >= 0; b--) reverse[units[b]!] = b
  return {
    ccsid,
    name,
    canEncode: true,
    decode: (bytes, start, end) => decodeTable(bytes, units, start, end),
    encode: (text) => encodeTable(text, reverse, substitute),
  }
}

/** ISO 8859-1: every byte is the code point of the same value, decoded natively. */
export function createLatin1Codec(ccsid: number): Codec {
  const units = Uint16Array.from({ length: 256 }, (_, b) => b)
  const base = createSingleByteCodec({
    ccsid,
    name: 'ISO 8859-1',
    substitute: 0x1a,
    table: String.fromCharCode(...units),
  })
  return {
    ...base,
    decode: (bytes, start, end) => {
      const [s, e] = clampRange(bytes.length, start, end)
      return asBuffer(bytes, s, e).toString('latin1')
    },
  }
}

function decodeTable(bytes: Uint8Array, units: Uint16Array, start?: number, end?: number): string {
  const [s, e] = clampRange(bytes.length, start, end)
  const out = Buffer.allocUnsafe((e - s) * 2)
  // Explicit little-endian writes, so this is correct on big-endian hosts too.
  for (let i = s, o = 0; i < e; i++, o += 2) {
    const unit = units[bytes[i]!]!
    out[o] = unit & 0xff
    out[o + 1] = unit >> 8
  }
  return out.toString('utf16le')
}

function encodeTable(text: string, reverse: Uint8Array, substitute: number): Buffer {
  const out = Buffer.allocUnsafe(text.length)
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit >= 0xd800 && unit <= 0xdfff) {
      // A surrogate pair is one character outside every single-byte table:
      // emit one substitution byte for the pair, and one for a lone surrogate.
      const low = text.charCodeAt(i + 1)
      if (unit <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) i++
      out[n++] = substitute
      continue
    }
    out[n++] = reverse[unit]!
  }
  return out.subarray(0, n)
}
