import type { Codec } from '../../encoding'
import { CP, codePointName, parameterMap, readU16, readU8 } from '../ddm'
import type { DdmObject } from '../ddm'
import { readString } from './ddm-strings'

/** DDM severity codes (SVRCOD). */
export const Severity = {
  INFO: 0,
  WARNING: 4,
  ERROR: 8,
  SEVERE: 16,
  /** Access damage: the RDB can no longer be used. */
  ACCDMG: 32,
  /** Permanent damage to the agent. */
  PRMDMG: 64,
  /** Session damage: the conversation is over. */
  SESDMG: 128,
} as const

/** The common parameters of any DDM reply message (`*RM`). */
export interface ReplyMessage {
  codePoint: number
  /** e.g. `RDBNFNRM`, or the hex code point for an unknown reply. */
  name: string
  svrcod: number | undefined
  rdbnam: string | undefined
  /** Server diagnostic text (SRVDGN), when the server sends any. */
  srvdgn: string | undefined
  /** Code point of the command or parameter the reply is about (CODPNT). */
  codpnt: number | undefined
  /** Conversational protocol error code (PRCCNVCD). */
  prccnvcd: number | undefined
  /** Syntax error code (SYNERRCD). */
  synerrcd: number | undefined
  /** Security check code (SECCHKCD). */
  secchkcd: number | undefined
}

/** Read the common parameters of a reply message. Unknown parameters are ignored. */
export function parseReplyMessage(obj: DdmObject, codec: Codec): ReplyMessage {
  const params = parameterMap(obj)
  const u8 = (cp: number) => {
    const p = params.get(cp)
    return p && p.data.length === 1 ? readU8(p) : undefined
  }
  const u16 = (cp: number) => {
    const p = params.get(cp)
    return p && p.data.length === 2 ? readU16(p) : undefined
  }
  const text = (cp: number) => {
    const p = params.get(cp)
    return p ? readString(p.data, codec) : undefined
  }
  return {
    codePoint: obj.codePoint,
    name: replyName(obj.codePoint),
    svrcod: u16(CP.SVRCOD),
    rdbnam: text(CP.RDBNAM),
    srvdgn: text(CP.SRVDGN),
    codpnt: u16(CP.CODPNT),
    prccnvcd: u8(CP.PRCCNVCD),
    synerrcd: u8(CP.SYNERRCD),
    secchkcd: u8(CP.SECCHKCD),
  }
}

export function replyName(codePoint: number): string {
  return codePointName(codePoint) ?? `X'${codePoint.toString(16).toUpperCase().padStart(4, '0')}'`
}
