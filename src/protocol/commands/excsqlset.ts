import type { Codec } from '../../encoding'
import { CP, DdmWriter } from '../ddm'
import { encodeSqlstt } from '../sql'
import type { CommandWithData } from './excsqlimm'
import { writePkgnamcsn } from './pkgnamcsn'
import type { PackageSection } from './pkgnamcsn'

export interface ExcsqlsetRequest {
  rdbnam: string
  /** Any section of a bound package: SET statements hold nothing in it. */
  section: PackageSection
  /** SET statements (`SET SCHEMA X`, `SET PATH = ...`), run in order. */
  statements: readonly string[]
  /** Put the text in SQLSTT's single-byte part (no mixed-byte CCSID). Default false. */
  singleByteText?: boolean
}

/**
 * DDM: EXCSQLSET (X'2014'), set SQL environment: run one or more SET
 * statements for special registers. Each statement follows as its own
 * SQLSTT object, all with the command's correlator. The server answers
 * with one SQLCARD, for the first statement that failed or the last one.
 */
export function buildExcsqlset(
  req: ExcsqlsetRequest,
  ddmCodec: Codec,
  sqlCodec: Codec,
): CommandWithData {
  if (req.statements.length === 0) throw new RangeError('EXCSQLSET needs at least one statement')
  const w = new DdmWriter().begin(CP.EXCSQLSET)
  writePkgnamcsn(w, req.rdbnam, req.section, ddmCodec)
  const command = w.end().finish()
  const data = req.statements.map((sql) =>
    new DdmWriter().param(CP.SQLSTT, encodeSqlstt(sql, sqlCodec, !req.singleByteText)).finish(),
  )
  return { command, data }
}
