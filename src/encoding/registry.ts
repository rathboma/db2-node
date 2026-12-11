import { UnsupportedCcsidError } from '../errors/encoding-error'
import type { Codec } from './codec'
import { createMultiByteCodec, MULTI_BYTE_CCSIDS } from './multi-byte'
import { createLatin1Codec, createSingleByteCodec } from './single-byte'
import { CODE_PAGE_TABLES } from './tables/index.generated'
import { createUtf16Codec, utf8 } from './unicode'

/** CCSID 65535 marks binary data (FOR BIT DATA): bytes, never text. */
export const BINARY_CCSID = 65535

export function isBinaryCcsid(ccsid: number): boolean {
  return ccsid === BINARY_CCSID
}

type Factory = () => Codec

// Tables are built on first use, so an app that only speaks UTF-8 never
// builds the EBCDIC reverse maps.
const FACTORIES = new Map<number, Factory>([
  [1208, () => utf8],
  [1200, () => createUtf16Codec(1200, 'UTF-16BE', true)],
  [13488, () => createUtf16Codec(13488, 'UCS-2BE', true)],
  [1202, () => createUtf16Codec(1202, 'UTF-16LE', false)],
  [819, () => createLatin1Codec(819)],
  // US-ASCII: Db2 for z/OS Unicode tables use it for FOR SBCS DATA columns
  // (USCCSID). Its bytes are 0x00-0x7F, which Latin-1 decodes the same way.
  [367, () => createLatin1Codec(367)],
  ...CODE_PAGE_TABLES.map((page): [number, Factory] => [
    page.ccsid,
    () => createSingleByteCodec(page),
  ]),
])

// CCSIDs that are the same code page as another one.
const ALIASES = new Map<number, number>([
  [5348, 1252], // Windows-1252 with euro, identical to the current 1252 table
  [17584, 13488], // UCS-2 big-endian, newer CCSID
])

const cache = new Map<number, Codec | null>()

/**
 * The codec for a CCSID, or undefined if none is available in this runtime.
 * Callers should look codecs up lazily, per column, so a CCSID the driver
 * does not know fails only when data in it is actually read.
 */
export function findCodec(ccsid: number): Codec | undefined {
  let codec = cache.get(ccsid)
  if (codec === undefined) {
    const alias = ALIASES.get(ccsid)
    codec = alias
      ? (findCodec(alias) ?? null)
      : (FACTORIES.get(ccsid)?.() ?? createMultiByteCodec(ccsid) ?? null)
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
  return [...FACTORIES.keys(), ...ALIASES.keys(), ...MULTI_BYTE_CCSIDS].sort((a, b) => a - b)
}
