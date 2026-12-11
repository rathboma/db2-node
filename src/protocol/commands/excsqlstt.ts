import { CP } from '../ddm'
import { DDM_FALSE, DDM_TRUE } from './excsqlimm'
import { beginSectionCommand } from './section-command'
import type { SectionTarget } from './section-command'

export interface ExcsqlsttOptions {
  /** RDBCMTOK: let the statement itself COMMIT or ROLLBACK. */
  allowCommit: boolean
  /** OUTEXP: the statement returns output values (CALL with OUT parameters). */
  outputExpected?: boolean
}

/**
 * DDM: EXCSQLSTT (X'200B'), execute the statement prepared in a section.
 * Parameter values follow as SQLDTA (and EXTDTA) objects. The server
 * answers with an SQLCARD (after RDBUPDRM when it changed the database), or
 * SQLDTARD when output values were expected.
 */
export function buildExcsqlstt(target: SectionTarget, options: ExcsqlsttOptions): Buffer {
  const w = beginSectionCommand(CP.EXCSQLSTT, target)
  w.paramU8(CP.RDBCMTOK, options.allowCommit ? DDM_TRUE : DDM_FALSE)
  if (options.outputExpected) w.paramU8(CP.OUTEXP, DDM_TRUE)
  return w.end().finish()
}
