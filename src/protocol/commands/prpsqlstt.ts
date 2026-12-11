import { CP } from '../ddm'
import { DDM_TRUE } from './excsqlimm'
import type { CommandWithData } from './excsqlimm'
import { beginSectionCommand, sqlsttObject } from './section-command'
import type { SectionTarget, SqlText } from './section-command'

/** DDM: TYPSQLDA, which SQLDA the server describes with. */
export const SqldaType = {
  /** Extended output SQLDA: columns with schema, table, base name, key and generated flags. */
  EXTENDED_OUTPUT: 4,
  /** Extended input SQLDA: parameters, with their mode. */
  EXTENDED_INPUT: 5,
} as const

/**
 * DDM: PRPSQLSTT (X'200D'), prepare an SQL statement in a section. With
 * RTNSQLDA the server answers with an SQLDARD describing the result columns
 * (an SQLCARD when the statement fails or, on some servers, has no result).
 */
export function buildPrpsqlstt(target: SectionTarget, text: SqlText): CommandWithData {
  const command = beginSectionCommand(CP.PRPSQLSTT, target)
    .paramU8(CP.RTNSQLDA, DDM_TRUE)
    .paramU8(CP.TYPSQLDA, SqldaType.EXTENDED_OUTPUT)
    .end()
    .finish()
  return { command, data: [sqlsttObject(text)] }
}
