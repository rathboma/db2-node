import type { Codec } from './codec'

/**
 * Codec for a single-byte code page given as a 256-character table, where
 * `table[b]` is the Unicode character for byte `b`. Used for EBCDIC (CCSID 37,
 * 500, 1047), ISO 8859-1 (819) and Windows-1252.
 */
export function createSingleByteCodec(
  ccsid: number,
  name: string,
  table: string,
  substitute: number,
): Codec {
  if (table.length !== 256) throw new Error(`CCSID ${ccsid}: table must have 256 entries`)
  const reverse = buildReverse(table)
  return {
    ccsid,
    name,
    canEncode: true,
    decode: (bytes) => decodeTable(bytes, table),
    encode: (text) => encodeTable(text, reverse, substitute),
  }
}

function buildReverse(table: string): Map<number, number> {
  const reverse = new Map<number, number>()
  for (let b = 0; b < 256; b++) reverse.set(table.charCodeAt(b), b)
  return reverse
}

function decodeTable(bytes: Uint8Array, table: string): string {
  let out = ''
  // Build in slices so very large values do not create one char per concat.
  const CHUNK = 4096
  for (let start = 0; start < bytes.length; start += CHUNK) {
    const end = Math.min(start + CHUNK, bytes.length)
    const chars = new Array<string>(end - start)
    for (let i = start; i < end; i++) chars[i - start] = table[bytes[i]!]!
    out += chars.join('')
  }
  return out
}

function encodeTable(text: string, reverse: Map<number, number>, substitute: number): Buffer {
  const out = Buffer.allocUnsafe(text.length)
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    // A surrogate pair is one character outside every single-byte table:
    // emit one substitution byte for the pair, not one per code unit.
    if (isHighSurrogate(unit) && isLowSurrogate(text.charCodeAt(i + 1))) i++
    out[n++] = reverse.get(unit) ?? substitute
  }
  return out.subarray(0, n)
}

function isHighSurrogate(unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff
}
