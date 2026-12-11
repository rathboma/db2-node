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
 * The EXCSAT request itself is always encoded with the default CCSID.
 */
export function negotiatedDdmCcsid(serverUnicodeMgrLevel: number | undefined): number {
  return serverUnicodeMgrLevel === DDM_UNICODE_CCSID ? DDM_UNICODE_CCSID : DDM_DEFAULT_CCSID
}

/** Codec for DDM character data, see negotiatedDdmCcsid(). */
export function ddmCodec(serverUnicodeMgrLevel?: number): Codec {
  return getCodec(negotiatedDdmCcsid(serverUnicodeMgrLevel))
}
