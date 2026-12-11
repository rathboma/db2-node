import { getCodec } from '../encoding'
import type { Codec } from '../encoding'
import type { ExpectReplyOptions } from '../protocol/commands'
import type { ServerProfile } from './server-profile'

/** What SQL commands need to know about the session to encode and decode. */
export interface SqlContext {
  rdbnam: string
  /** Codec for DDM character parameters (PKGNAMCSN, ...). */
  ddmCodec: Codec
  /** Codec for SQL statement text: the mixed-byte CCSID, else the single-byte one. */
  sqlCodec: Codec
  /** True when statement text goes in the mixed-byte part of SQLSTT. */
  sqlMixed: boolean
  /** For reading replies; `context` is filled in per command. */
  reply: Omit<ExpectReplyOptions, 'context'>
}

/** UTF-8, which the driver asks for in TYPDEFOVR, when the server names no CCSID. */
const FALLBACK_CCSID = 1208

export function sqlContext(server: ServerProfile): SqlContext {
  const { ccsids } = server
  const ddmCodec = getCodec(server.ddmCcsid)
  return {
    rdbnam: server.database,
    ddmCodec,
    sqlCodec: getCodec(ccsids.mbc || ccsids.sbc || FALLBACK_CCSID),
    sqlMixed: Boolean(ccsids.mbc) || !ccsids.sbc,
    reply: {
      codec: ddmCodec,
      sqlcard: {
        littleEndian: server.littleEndian,
        codec: getCodec(ccsids.sbc || FALLBACK_CCSID),
        mixedCodec: getCodec(ccsids.mbc || ccsids.sbc || FALLBACK_CCSID),
      },
    },
  }
}
