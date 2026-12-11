import { CP } from '../ddm'
import { writeBlockOptions } from './opnqry'
import type { BlockOptions } from './opnqry'
import { beginSectionCommand } from './section-command'
import type { SectionTarget } from './section-command'

/** DDM: RTNEXTDTA X'02' (RTNEXTALL): send every EXTDTA of the rows in the reply. */
const RTNEXTALL = 0x02

/**
 * DDM: CNTQRY (X'2006'), fetch the next query block(s) of an open cursor.
 * The server answers QRYDTA (and EXTDTA for LOB columns), or ENDQRYRM and
 * an SQLCARD once the rows are done.
 */
export function buildCntqry(target: SectionTarget, instance: bigint, blocks: BlockOptions): Buffer {
  return writeBlockOptions(beginSectionCommand(CP.CNTQRY, target), blocks)
    .paramU64(CP.QRYINSID, instance)
    .paramU8(CP.RTNEXTDTA, RTNEXTALL)
    .end()
    .finish()
}
