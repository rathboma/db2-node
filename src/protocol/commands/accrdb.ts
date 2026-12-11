import type { Codec } from '../../encoding'
import { Db2ProtocolError } from '../../errors'
import { CP, DdmWriter, parameterMap, readParameters, readU16, requireParameter } from '../ddm'
import type { DdmObject } from '../ddm'
import { RDBNAM_MIN_LENGTH, readString, writeString } from './ddm-strings'

/** CCSIDs for character data (TYPDEFOVR). 0 or undefined means not given. */
export interface CcsidOverrides {
  /** Single-byte character data. */
  sbc?: number
  /** Double-byte (graphic) character data. */
  dbc?: number
  /** Mixed-byte character data. */
  mbc?: number
}

export interface AccrdbRequest {
  rdbnam: string
  /** Client product id, e.g. `DNC01000`: 3 letters and 5 digits. */
  prdid: string
  /** Data representation the client uses, e.g. `QTDSQLX86`. */
  typdefnam: string
  typdefovr: CcsidOverrides
  /** Correlation token naming this unit of work (CRRTKN). */
  crrtkn: Uint8Array
}

/** DDM: ACCRDB (X'2001'), access the relational database. */
export function buildAccrdb(req: AccrdbRequest, codec: Codec): Buffer {
  const w = new DdmWriter().begin(CP.ACCRDB)
  writeString(w, CP.RDBNAM, req.rdbnam, codec, RDBNAM_MIN_LENGTH)
  // DDM: RDBACCCL names the access manager class: SQLAM.
  w.paramU16(CP.RDBACCCL, CP.SQLAM)
  writeString(w, CP.PRDID, req.prdid, codec)
  writeString(w, CP.TYPDEFNAM, req.typdefnam, codec)
  w.param(CP.CRRTKN, req.crrtkn)
  w.begin(CP.TYPDEFOVR)
  if (req.typdefovr.sbc) w.paramU16(CP.CCSIDSBC, req.typdefovr.sbc)
  if (req.typdefovr.dbc) w.paramU16(CP.CCSIDDBC, req.typdefovr.dbc)
  if (req.typdefovr.mbc) w.paramU16(CP.CCSIDMBC, req.typdefovr.mbc)
  w.end()
  return w.end().finish()
}

export interface AccrdbReply {
  svrcod: number
  /** Server product id, e.g. `SQL11058` for Db2 LUW 11.5.8. */
  prdid: string
  /** Data representation of the server, e.g. `QTDSQLX86` (little-endian). */
  typdefnam: string
  typdefovr: CcsidOverrides
  crrtkn: Uint8Array | undefined
  /** Token for interrupting a running request (INTRDBRQS), if the server supports it. */
  rdbinttkn: Uint8Array | undefined
  /** Package default character subtype, when sent. */
  pkgdftcst: number | undefined
  /** User id the server associated with the connection, when sent. */
  usrid: string | undefined
}

/** DDM: ACCRDBRM (X'2201'), access to RDB completed. */
export function parseAccrdbrm(obj: DdmObject, codec: Codec): AccrdbReply {
  if (obj.codePoint !== CP.ACCRDBRM) {
    throw new Db2ProtocolError('expected ACCRDBRM', { offset: obj.offset })
  }
  const params = parameterMap(obj)
  const text = (cp: number) => {
    const p = params.get(cp)
    return p ? readString(p.data, codec) : undefined
  }
  const ovr = params.get(CP.TYPDEFOVR)
  const cst = params.get(CP.PKGDFTCST)
  return {
    svrcod: readU16(requireParameter(params, CP.SVRCOD, obj)),
    prdid: readString(requireParameter(params, CP.PRDID, obj).data, codec),
    typdefnam: readString(requireParameter(params, CP.TYPDEFNAM, obj).data, codec),
    typdefovr: ovr ? parseCcsidOverrides(ovr) : {},
    crrtkn: params.get(CP.CRRTKN)?.data,
    rdbinttkn: params.get(CP.RDBINTTKN)?.data,
    pkgdftcst: cst && cst.data.length === 2 ? readU16(cst) : undefined,
    usrid: text(CP.USRID),
  }
}

/** TYPDEFOVR: optional CCSIDSBC, CCSIDDBC and CCSIDMBC, 2 bytes each. */
export function parseCcsidOverrides(obj: DdmObject): CcsidOverrides {
  const out: CcsidOverrides = {}
  for (const p of readParameters(obj)) {
    if (p.codePoint === CP.CCSIDSBC) out.sbc = readU16(p)
    else if (p.codePoint === CP.CCSIDDBC) out.dbc = readU16(p)
    else if (p.codePoint === CP.CCSIDMBC) out.mbc = readU16(p)
  }
  return out
}
