/**
 * A codec converts between JS strings and the bytes of one CCSID.
 *
 * DRDA tags character data with a CCSID: DDM parameters (EBCDIC 500 until
 * Unicode is negotiated), SQL text, and each character column in a FD:OCA
 * descriptor (single-byte, double-byte and mixed CCSIDs from TYPDEFOVR or the
 * column's own override).
 */
export interface Codec {
  /** The CCSID this codec implements. Aliases share one codec object. */
  readonly ccsid: number
  /** Human readable name, for errors and traces. */
  readonly name: string
  /** False for decode-only codecs (multi-byte Asian code pages). */
  readonly canEncode: boolean
  /**
   * Decode `bytes[start, end)` into a string. Never throws: invalid sequences
   * (including lone UTF-16 surrogates) become U+FFFD, and single-byte tables
   * map every byte. The range lets row decoders read cells in place.
   */
  decode(bytes: Uint8Array, start?: number, end?: number): string
  /**
   * Encode a string. Characters the code page cannot represent become its
   * substitution character; lone surrogates become U+FFFD (or the substitution
   * byte in single-byte code pages). Throws UnsupportedCcsidError if `canEncode` is false.
   */
  encode(text: string): Buffer
  /**
   * A decoder for data that arrives in pieces (a LOB read in chunks), for
   * code pages where a character can span two pieces. Each call decodes one
   * piece, keeping a cut character for the next; `final` flushes it.
   * Codecs without one decode each piece on its own (single-byte pages).
   */
  streamDecoder?(): ChunkDecoder
}

/** Decodes successive pieces of one value; see `Codec.streamDecoder`. */
export type ChunkDecoder = (bytes: Uint8Array, final: boolean) => string

/** A piece-by-piece decoder for `codec`. */
export function chunkDecoder(codec: Codec): ChunkDecoder {
  return codec.streamDecoder?.() ?? ((bytes) => codec.decode(bytes))
}

/** Zero-copy Buffer view of `bytes[start, end)`. */
export function asBuffer(bytes: Uint8Array, start = 0, end = bytes.length): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset + start, Math.max(0, end - start))
}

/** Clamp a decode range to the array, like `subarray` does. */
export function clampRange(length: number, start = 0, end = length): [number, number] {
  const s = Math.min(Math.max(start, 0), length)
  return [s, Math.min(Math.max(end, s), length)]
}
