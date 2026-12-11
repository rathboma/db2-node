import type { Codec } from '../../encoding'
import type { DdmWriter } from '../ddm'

/**
 * Write a DDM character parameter. `minLength` pads with spaces, for
 * parameters such as RDBNAM that DDM defines with a fixed minimum size.
 */
export function writeString(
  w: DdmWriter,
  codePoint: number,
  value: string,
  codec: Codec,
  minLength = 0,
): DdmWriter {
  return w.param(codePoint, codec.encode(value.padEnd(minLength, ' ')))
}

/** Decode a DDM character parameter, trimming the padding servers add. */
export function readString(data: Uint8Array, codec: Codec): string {
  return codec.decode(data).trimEnd()
}

/**
 * DDM: RDBNAM is at least 18 bytes, padded with spaces (longer names are
 * allowed from SQLAM level 8).
 */
export const RDBNAM_MIN_LENGTH = 18
