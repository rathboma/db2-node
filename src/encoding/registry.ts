import { UnsupportedCcsidError } from '../errors/encoding-error'
import type { Codec } from './codec'
import { createMultiByteCodec, MULTI_BYTE_CCSIDS } from './multi-byte'
import { createSingleByteCodec } from './single-byte'
import { CCSID_37_NAME, CCSID_37_SUBSTITUTE, CCSID_37_TABLE } from './tables/ccsid-37.generated'
import { CCSID_500_NAME, CCSID_500_SUBSTITUTE, CCSID_500_TABLE } from './tables/ccsid-500.generated'
import {
  CCSID_1047_NAME,
  CCSID_1047_SUBSTITUTE,
  CCSID_1047_TABLE,
} from './tables/ccsid-1047.generated'
import {
  CCSID_1252_NAME,
  CCSID_1252_SUBSTITUTE,
  CCSID_1252_TABLE,
} from './tables/ccsid-1252.generated'
import { createUtf16Codec, utf8 } from './unicode'

/** CCSID 65535 marks binary data (FOR BIT DATA): bytes, never text. */
export const BINARY_CCSID = 65535

export function isBinaryCcsid(ccsid: number): boolean {
  return ccsid === BINARY_CCSID
}

type Factory = () => Codec

const latin1Table = String.fromCharCode(...Array.from({ length: 256 }, (_, b) => b))

// Tables are built on first use, so an app that only speaks UTF-8 never
// builds the EBCDIC reverse maps.
const FACTORIES = new Map<number, Factory>([
  [1208, () => utf8],
  [1200, () => createUtf16Codec(1200, 'UTF-16BE', true)],
  [13488, () => createUtf16Codec(13488, 'UCS-2BE', true)],
  [1202, () => createUtf16Codec(1202, 'UTF-16LE', false)],
  [819, () => createSingleByteCodec(819, 'ISO 8859-1', latin1Table, 0x1a)],
  [
    1252,
    () => createSingleByteCodec(1252, CCSID_1252_NAME, CCSID_1252_TABLE, CCSID_1252_SUBSTITUTE),
  ],
  [37, () => createSingleByteCodec(37, CCSID_37_NAME, CCSID_37_TABLE, CCSID_37_SUBSTITUTE)],
  [500, () => createSingleByteCodec(500, CCSID_500_NAME, CCSID_500_TABLE, CCSID_500_SUBSTITUTE)],
  [
    1047,
    () => createSingleByteCodec(1047, CCSID_1047_NAME, CCSID_1047_TABLE, CCSID_1047_SUBSTITUTE),
  ],
])

const cache = new Map<number, Codec | null>()

/** The codec for a CCSID, or undefined if none is available in this runtime. */
export function findCodec(ccsid: number): Codec | undefined {
  let codec = cache.get(ccsid)
  if (codec === undefined) {
    codec = FACTORIES.get(ccsid)?.() ?? createMultiByteCodec(ccsid) ?? null
    cache.set(ccsid, codec)
  }
  return codec ?? undefined
}

/**
 * The codec for a CCSID reported by the server. Throws UnsupportedCcsidError
 * for unknown CCSIDs and for 65535 (binary data has no character codec).
 */
export function getCodec(ccsid: number): Codec {
  const codec = findCodec(ccsid)
  if (codec) return codec
  const detail = isBinaryCcsid(ccsid) ? 'binary data (FOR BIT DATA) has no codec' : undefined
  throw new UnsupportedCcsidError(ccsid, undefined, detail)
}

export function hasCodec(ccsid: number): boolean {
  return findCodec(ccsid) !== undefined
}

/** Every CCSID the registry knows, including decode-only ones this runtime may lack. */
export function knownCcsids(): number[] {
  return [...FACTORIES.keys(), ...MULTI_BYTE_CCSIDS].sort((a, b) => a - b)
}
