import type { Codec } from '../../encoding'
import { Db2ProtocolError } from '../../errors'
import { CP, DdmWriter, parameterMap, readU16, readU8, requireParameter } from '../ddm'
import type { DdmObject } from '../ddm'
import { RDBNAM_MIN_LENGTH, writeString } from './ddm-strings'
import { SecMec } from './secmec'

/** Credentials as sent: clear text for USRIDPWD, ciphertext for EUSRIDPWD. */
export type SecchkCredentials =
  | { secmec: typeof SecMec.USRIDPWD; user: string; password: string }
  | { secmec: typeof SecMec.EUSRIDPWD; encryptedUser: Uint8Array; encryptedPassword: Uint8Array }

/**
 * DDM: SECCHK (X'106E'), security check. The result holds the password or
 * its ciphertext: callers should zero it once it has been written.
 */
export function buildSecchk(rdbnam: string, creds: SecchkCredentials, codec: Codec): Buffer {
  const w = new DdmWriter().begin(CP.SECCHK).paramU16(CP.SECMEC, creds.secmec)
  writeString(w, CP.RDBNAM, rdbnam, codec, RDBNAM_MIN_LENGTH)
  if (creds.secmec === SecMec.USRIDPWD) {
    writeString(w, CP.USRID, creds.user, codec)
    const password = codec.encode(creds.password)
    w.param(CP.PASSWORD, password)
    password.fill(0)
  } else {
    // DDM: EUSRIDPWD sends two SECTKNs, the encrypted user id then password.
    w.param(CP.SECTKN, creds.encryptedUser)
    w.param(CP.SECTKN, creds.encryptedPassword)
  }
  const out = w.end().finish()
  w.wipe()
  return out
}

export interface SecchkReply {
  /** Severity code: 0 means the credentials were accepted. */
  svrcod: number
  /** Security check code: 0 means accepted, see Db2AuthenticationError for the rest. */
  secchkcd: number
}

/** DDM: SECCHKRM (X'1219'), security check reply message. */
export function parseSecchkrm(obj: DdmObject): SecchkReply {
  if (obj.codePoint !== CP.SECCHKRM) {
    throw new Db2ProtocolError('expected SECCHKRM', { offset: obj.offset })
  }
  const params = parameterMap(obj)
  return {
    svrcod: readU16(requireParameter(params, CP.SVRCOD, obj)),
    secchkcd: readU8(requireParameter(params, CP.SECCHKCD, obj)),
  }
}
