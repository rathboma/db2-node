import { Db2ProtocolError } from '../../errors'
import { CP, DdmWriter, parameterMap, readU8 } from '../ddm'
import type { DdmObject } from '../ddm'
import { expectReply } from './expect-reply'
import type { ExpectReplyOptions } from './expect-reply'

/** DDM: UOWDSP, how the unit of work ended. */
export const UowDisposition = { COMMITTED: 1, ROLLED_BACK: 2 } as const

/** DDM: RDBCMM (X'200E'), commit the unit of work. No parameters. */
export function buildRdbcmm(): Buffer {
  return new DdmWriter().begin(CP.RDBCMM).end().finish()
}

/**
 * DDM: ENDUOWRM (X'220C'), the reply to RDBCMM and RDBRLLBCK. Db2 sends it
 * with SVRCOD 4 (warning) and an SQLCARD. Returns the UOWDSP value.
 */
export function parseEnduowrm(replies: readonly DdmObject[], options: ExpectReplyOptions): number {
  const obj = expectReply(replies, CP.ENDUOWRM, options)
  const dsp = parameterMap(obj).get(CP.UOWDSP)
  if (!dsp) throw new Db2ProtocolError('ENDUOWRM is missing UOWDSP', { offset: obj.offset })
  return readU8(dsp)
}
