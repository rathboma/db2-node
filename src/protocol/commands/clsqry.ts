import { CP } from '../ddm'
import { beginSectionCommand } from './section-command'
import type { SectionTarget } from './section-command'

/**
 * DDM: CLSQRY (X'2005'), close an open cursor before its last row. The
 * server answers with an SQLCARD, or QRYNOPRM if the cursor is not open.
 */
export function buildClsqry(target: SectionTarget, instance: bigint): Buffer {
  return beginSectionCommand(CP.CLSQRY, target).paramU64(CP.QRYINSID, instance).end().finish()
}
