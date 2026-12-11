import { CP } from '../ddm'
import { DDM_FALSE, DDM_TRUE } from './excsqlimm'
import { writeBlockOptions } from './opnqry'
import type { BlockOptions } from './opnqry'
import { beginSectionCommand } from './section-command'
import type { SectionTarget } from './section-command'

export interface ExcsqlsttOptions {
  /** RDBCMTOK: let the statement itself COMMIT or ROLLBACK. */
  allowCommit: boolean
  /** OUTEXP: the statement returns output values (CALL with OUT parameters). */
  outputExpected?: boolean
  /**
   * Return a CALL's result sets (MAXRSLCNT X'FFFF', all of them), in query
   * blocks of this size. Without it the server returns none.
   */
  resultSets?: BlockOptions
}

/** DDM: MAXRSLCNT X'FFFF': return every result set. */
const ALL_RESULT_SETS = 0xffff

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
  if (options.resultSets) {
    writeBlockOptions(w, options.resultSets)
    w.paramU16(CP.MAXRSLCNT, ALL_RESULT_SETS)
  }
  return w.end().finish()
}
