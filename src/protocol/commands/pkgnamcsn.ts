import type { Codec } from '../../encoding'
import type { DdmWriter } from '../ddm'
import { CP } from '../ddm'

/** A section of a bound package: where a dynamic SQL statement runs. */
export interface PackageSection {
  /** Collection (RDBCOLID), e.g. `NULLID`. */
  collection: string
  /** Package id (PKGID), e.g. `SYSSH200`. */
  packageId: string
  /** Consistency token (PKGCNSTKN), 8 bytes, e.g. `SYSLVL01`. */
  consistencyToken: string
  /** Section number (PKGSN), from 1. */
  section: number
}

/** DDM: RDBNAM, RDBCOLID and PKGID are 18 bytes, padded with spaces, at SQLAM 7+. */
const NAME_LENGTH = 18
const TOKEN_LENGTH = 8

/**
 * DDM: PKGNAMCSN (X'2113'), package name, consistency token and section
 * number: RDBNAM, RDBCOLID and PKGID (18 bytes each), PKGCNSTKN (8 bytes),
 * PKGSN (2 bytes). Longer names need the SQLAM 7 variable form, which the
 * NULLID packages never do.
 */
export function writePkgnamcsn(
  w: DdmWriter,
  rdbnam: string,
  pkg: PackageSection,
  codec: Codec,
): DdmWriter {
  const fixed = (value: string, length: number) => {
    const bytes = codec.encode(value.padEnd(length, ' '))
    if (bytes.length !== length) {
      throw new RangeError(`PKGNAMCSN field "${value}" is longer than ${length} bytes`)
    }
    return bytes
  }
  if (!Number.isInteger(pkg.section) || pkg.section < 1 || pkg.section > 0x7fff) {
    throw new RangeError(`section number ${pkg.section} is not 1-32767`)
  }
  const sn = Buffer.alloc(2)
  sn.writeUInt16BE(pkg.section)
  return w
    .begin(CP.PKGNAMCSN)
    .bytes(fixed(rdbnam, NAME_LENGTH))
    .bytes(fixed(pkg.collection, NAME_LENGTH))
    .bytes(fixed(pkg.packageId, NAME_LENGTH))
    .bytes(fixed(pkg.consistencyToken, TOKEN_LENGTH))
    .bytes(sn)
    .end()
}
