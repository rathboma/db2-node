import { CP } from '../ddm'
import { SqldaType } from './prpsqlstt'
import { beginSectionCommand } from './section-command'
import type { SectionTarget } from './section-command'

/**
 * DDM: DSCSQLSTT (X'2008'), describe the parameters of the statement
 * prepared in a section. The answer is an SQLDARD (an SQLCARD when there
 * is nothing to describe or the statement is not prepared).
 */
export function buildDscsqlstt(target: SectionTarget): Buffer {
  return beginSectionCommand(CP.DSCSQLSTT, target)
    .paramU8(CP.TYPSQLDA, SqldaType.EXTENDED_INPUT)
    .end()
    .finish()
}
