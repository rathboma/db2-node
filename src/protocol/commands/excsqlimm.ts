import type { Codec } from '../../encoding'
import { CP, DdmWriter } from '../ddm'
import { encodeSqlstt } from '../sql'
import { writePkgnamcsn } from './pkgnamcsn'
import type { PackageSection } from './pkgnamcsn'

export interface ExcsqlimmRequest {
  rdbnam: string
  section: PackageSection
  sql: string
  /** RDBCMTOK: let the statement itself be COMMIT or ROLLBACK. Default true. */
  allowCommit?: boolean
  /** Put the text in SQLSTT's single-byte part (no mixed-byte CCSID). Default false. */
  singleByteText?: boolean
}

/** The command and its SQLSTT data: send the second in an OBJDSS with the same correlator. */
export interface CommandWithData {
  command: Buffer
  data: Buffer[]
}

/** DDM: TRUE and FALSE for boolean parameters are EBCDIC '1' and '0'. */
export const DDM_TRUE = 0xf1
export const DDM_FALSE = 0xf0

/**
 * DDM: EXCSQLIMM (X'200A'), execute an SQL statement immediately. The
 * statement text follows as an SQLSTT object. The server answers with an
 * SQLCARD, after RDBUPDRM if the statement changed the database.
 * `ddmCodec` encodes PKGNAMCSN; `sqlCodec` is the mixed-byte CCSID's codec.
 */
export function buildExcsqlimm(
  req: ExcsqlimmRequest,
  ddmCodec: Codec,
  sqlCodec: Codec,
): CommandWithData {
  const w = new DdmWriter().begin(CP.EXCSQLIMM)
  writePkgnamcsn(w, req.rdbnam, req.section, ddmCodec)
  w.paramU8(CP.RDBCMTOK, req.allowCommit === false ? DDM_FALSE : DDM_TRUE)
  const command = w.end().finish()
  const sqlstt = new DdmWriter()
    .param(CP.SQLSTT, encodeSqlstt(req.sql, sqlCodec, !req.singleByteText))
    .finish()
  return { command, data: [sqlstt] }
}
