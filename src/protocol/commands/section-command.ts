import type { Codec } from '../../encoding'
import { CP, DdmWriter } from '../ddm'
import { encodeSqlstt } from '../sql'
import { writePkgnamcsn } from './pkgnamcsn'
import type { PackageSection } from './pkgnamcsn'

/** Where an SQL command runs, and the codecs to name it with. */
export interface SectionTarget {
  rdbnam: string
  section: PackageSection
  /** Codec for DDM character parameters (PKGNAMCSN). */
  ddmCodec: Codec
}

/** Open a command whose first parameter is PKGNAMCSN; the caller adds the rest and calls end(). */
export function beginSectionCommand(codePoint: number, target: SectionTarget): DdmWriter {
  const w = new DdmWriter().begin(codePoint)
  return writePkgnamcsn(w, target.rdbnam, target.section, target.ddmCodec)
}

/** SQL text as an SQLSTT object, sent in an OBJDSS after its command. */
export interface SqlText {
  sql: string
  codec: Codec
  /** Put the text in the mixed-byte part (default) or the single-byte part. */
  mixed?: boolean
}

export function sqlsttObject(text: SqlText): Buffer {
  return new DdmWriter()
    .param(CP.SQLSTT, encodeSqlstt(text.sql, text.codec, text.mixed ?? true))
    .finish()
}
