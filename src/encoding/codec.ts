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
   * Decode bytes into a string. Never throws: invalid sequences become U+FFFD,
   * and single-byte tables map every byte.
   */
  decode(bytes: Uint8Array): string
  /**
   * Encode a string. Characters the code page cannot represent become its
   * substitution character. Throws UnsupportedCcsidError if `canEncode` is false.
   */
  encode(text: string): Buffer
}

/** Zero-copy Buffer view of a Uint8Array. */
export function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
}
