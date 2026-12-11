import type { Codec } from '../../encoding'
import { CP, DdmWriter } from '../ddm'
import { writeString } from './ddm-strings'

/** DDM: RDBNAM is padded to 18 bytes in the fixed form. */
const RDBNAM_LENGTH = 18

/**
 * DDM: INTRDBRQS (X'2003'), interrupt the request running on another
 * connection, named by the RDBINTTKN that connection got in ACCRDBRM. Sent
 * after EXCSAT on a new connection of its own; Db2 answers CMDCMPRM, and the
 * interrupted statement fails with SQLCODE -952 (SQLSTATE 57014).
 */
export function buildIntrdbrqs(rdbnam: string, token: Uint8Array, codec: Codec): Buffer {
  const w = new DdmWriter().begin(CP.INTRDBRQS)
  writeString(w, CP.RDBNAM, rdbnam.padEnd(RDBNAM_LENGTH, ' '), codec)
  w.param(CP.RDBINTTKN, token)
  return w.end().finish()
}
