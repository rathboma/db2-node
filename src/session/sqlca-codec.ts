import { findCodec, getCodec } from '../encoding'
import type { Codec } from '../encoding'

/** UTF-8, which the driver asks for in TYPDEFOVR. */
const UNICODE = 1208
/** EBCDIC US: digits, letters and blanks (SQLSTATE, SQLERRPROC) are the same in every EBCDIC page. */
const EBCDIC = 37

/**
 * Codec for SQLCA text the server sends, never throwing: a server CCSID
 * without a codec (a Japanese z/OS subsystem, an IBM i job at 65535) must
 * not stop every statement, only garble token text. An unknown CCSID falls
 * back to EBCDIC on a big-endian server (z/OS, IBM i), else to UTF-8.
 */
export function sqlcaCodec(ccsid: number | undefined, littleEndian: boolean): Codec {
  const known = ccsid ? findCodec(ccsid) : undefined
  return known ?? getCodec(littleEndian ? UNICODE : EBCDIC)
}

/**
 * Codec for the SQLCARD of a failed ACCRDB, which comes before the server
 * names its CCSIDs: a guess from the server class. Db2 LUW names itself
 * `QDB2/<platform>` and answers in Unicode; anything else (z/OS, IBM i) is
 * taken to be EBCDIC.
 */
export function connectSqlcaCodec(srvclsnm: string | undefined): Codec {
  return getCodec(!srvclsnm || srvclsnm.startsWith('QDB2/') ? UNICODE : EBCDIC)
}
