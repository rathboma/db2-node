import { getCodec } from '../encoding'
import type { Codec } from '../encoding'
import type { ExpectReplyOptions } from '../protocol/commands'
import { CP } from '../protocol/ddm'
import type { RowDecoderOptions, SqldtaOptions } from '../protocol/sql'
import { REQUESTER_DATA } from './requester'
import { sqlcaCodec as sqlcaCodecFor } from './sqlca-codec'
import type { ServerProfile } from './server-profile'

/** What SQL commands need to know about the session to encode and decode. */
export interface SqlContext {
  rdbnam: string
  /** Codec for DDM character parameters (PKGNAMCSN, ...). */
  ddmCodec: Codec
  /**
   * Codec for SQL statement text. Text the driver sends is in its own
   * CCSIDs (ACCRDB TYPDEFOVR: UTF-8), whatever the server's are.
   */
  sqlCodec: Codec
  /** True when statement text goes in the mixed-byte part of SQLSTT. */
  sqlMixed: boolean
  /** For encoding parameters (SQLDTA): the driver's own byte order, not the server's. */
  parameters: SqldtaOptions
  /** For decoding rows the server sends; add `types` per statement. */
  rows: Omit<RowDecoderOptions, 'types'>
  /** For reading replies; `context` is filled in per command. */
  reply: Omit<ExpectReplyOptions, 'context'>
  /** SQLAM level the server agreed to: it picks the SQLDARD layout. */
  sqlam: number
  /**
   * False when the server drops prepared statements as a unit of work ends:
   * Db2 for z/OS, whose NULLID packages are bound KEEPDYNAMIC(NO).
   */
  keepsPrepared: boolean
}

/** SQLAM level assumed when EXCSATRD names none: the level Db2 LUW 11.5 grants. */
const SQLAM_DEFAULT = 10

/** UTF-8, which the driver asks for in TYPDEFOVR, when the server names no CCSID. */
const FALLBACK_CCSID = 1208

export function sqlContext(server: ServerProfile): SqlContext {
  const { ccsids } = server
  const ddmCodec = getCodec(server.ddmCcsid)
  // A missing CCSID means the server sends UTF-8, as the driver asked; an
  // unknown one must not stop every statement (sqlca-codec.ts).
  const sqlcaCodec = sqlcaCodecFor(ccsids.sbc || FALLBACK_CCSID, server.littleEndian)
  return {
    rdbnam: server.database,
    ddmCodec,
    sqlCodec: getCodec(REQUESTER_DATA.ccsids.mbc),
    sqlMixed: true,
    parameters: { littleEndian: REQUESTER_DATA.littleEndian },
    rows: {
      littleEndian: server.littleEndian,
      hexFloat: server.hexFloat,
      ccsids,
      sqlcaCodec,
    },
    sqlam: server.managers.get(CP.SQLAM) ?? SQLAM_DEFAULT,
    keepsPrepared: server.product !== 'ZOS',
    reply: {
      codec: ddmCodec,
      sqlcard: {
        littleEndian: server.littleEndian,
        codec: sqlcaCodec,
        mixedCodec: sqlcaCodecFor(ccsids.mbc || ccsids.sbc || FALLBACK_CCSID, server.littleEndian),
      },
    },
  }
}
