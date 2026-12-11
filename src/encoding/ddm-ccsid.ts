import type { Codec } from './codec'
import { getCodec } from './registry'

/**
 * CCSID of DDM character parameters (EXTNAM, SRVNAM, RDBNAM, USRID, PRDID,
 * ...). DDM defines them as EBCDIC CCSID 500 unless the client and server
 * agree on Unicode through the Unicode manager.
 */
export const DDM_DEFAULT_CCSID = 500

/** UTF-8: the only Unicode CCSID DDM's Unicode manager negotiates. */
export const DDM_UNICODE_CCSID = 1208

/**
 * Level to send for UNICODEMGR (X'1C08') in EXCSAT's MGRLVLLS. The level of
 * the Unicode manager is a CCSID: 1208 asks the server to use UTF-8 for DDM
 * character data on this connection.
 */
export const UNICODEMGR_REQUEST_LEVEL = DDM_UNICODE_CCSID

/**
 * CCSID for DDM character data after EXCSAT, from the UNICODEMGR level the
 * server returns in EXCSATRD's MGRLVLLS. A server that omits UNICODEMGR, or
 * answers with any level other than 1208 (0 means not supported), keeps EBCDIC.
 * The EXCSAT request itself is always encoded with the default CCSID. Which
 * CCSID the EXCSATRD reply's own strings use when the server accepts 1208 is
 * not pinned down here: decode them with guessDdmCcsid().
 */
export function negotiatedDdmCcsid(serverUnicodeMgrLevel: number | undefined): number {
  return serverUnicodeMgrLevel === DDM_UNICODE_CCSID ? DDM_UNICODE_CCSID : DDM_DEFAULT_CCSID
}

/** Codec for DDM character data, see negotiatedDdmCcsid(). */
export function ddmCodec(serverUnicodeMgrLevel?: number): Codec {
  return getCodec(negotiatedDdmCcsid(serverUnicodeMgrLevel))
}

/**
 * Best guess at the CCSID of a DDM character value whose encoding is not
 * known for sure (the strings in EXCSATRD). DDM names are ASCII-invariant
 * text: in UTF-8 every byte is below 0x80, while EBCDIC letters and digits
 * are 0x81 and above. A value of only EBCDIC spaces (0x40) reads as UTF-8 '@'
 * and is the one case this gets wrong.
 */
export function guessDdmCcsid(bytes: Uint8Array): number {
  return bytes.some((b) => b >= 0x80) ? DDM_DEFAULT_CCSID : DDM_UNICODE_CCSID
}
