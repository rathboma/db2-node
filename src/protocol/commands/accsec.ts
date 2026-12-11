import type { Codec } from '../../encoding'
import { Db2ProtocolError } from '../../errors'
import { CP, DdmWriter, parameterMap, readU8 } from '../ddm'
import type { DdmObject } from '../ddm'
import { RDBNAM_MIN_LENGTH, writeString } from './ddm-strings'

export interface AccsecRequest {
  secmec: number
  rdbnam: string
  /** The client's Diffie-Hellman public key, for encrypted mechanisms. */
  sectkn?: Uint8Array
}

/** DDM: ACCSEC (X'106D'), access security: propose a security mechanism. */
export function buildAccsec(req: AccsecRequest, codec: Codec): Buffer {
  const w = new DdmWriter().begin(CP.ACCSEC).paramU16(CP.SECMEC, req.secmec)
  writeString(w, CP.RDBNAM, req.rdbnam, codec, RDBNAM_MIN_LENGTH)
  if (req.sectkn) w.param(CP.SECTKN, req.sectkn)
  return w.end().finish()
}

export interface AccsecReply {
  /**
   * The mechanism the server accepted, or, when it refused the proposed one,
   * every mechanism it supports.
   */
  secmec: number[]
  /** The server's Diffie-Hellman public key, for encrypted mechanisms. */
  sectkn: Uint8Array | undefined
  /** Security check code, when the server reports a problem here. */
  secchkcd: number | undefined
}

/** DDM: ACCSECRD (X'14AC'), access security reply data. */
export function parseAccsecrd(obj: DdmObject): AccsecReply {
  if (obj.codePoint !== CP.ACCSECRD) {
    throw new Db2ProtocolError('expected ACCSECRD', { offset: obj.offset })
  }
  const params = parameterMap(obj)
  const mec = params.get(CP.SECMEC)
  if (!mec || mec.data.length === 0 || mec.data.length % 2 !== 0) {
    throw new Db2ProtocolError('ACCSECRD has no valid SECMEC', { offset: obj.offset })
  }
  const secmec: number[] = []
  for (let i = 0; i < mec.data.length; i += 2) secmec.push((mec.data[i]! << 8) | mec.data[i + 1]!)
  const chk = params.get(CP.SECCHKCD)
  return {
    secmec,
    sectkn: params.get(CP.SECTKN)?.data,
    secchkcd: chk ? readU8(chk) : undefined,
  }
}
