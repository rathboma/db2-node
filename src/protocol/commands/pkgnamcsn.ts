import type { Codec } from '../../encoding'
import { Db2ProtocolError } from '../../errors'
import type { DdmObject, DdmWriter } from '../ddm'
import { CP } from '../ddm'

/** A section of a bound package: where a dynamic SQL statement runs. */
export interface PackageSection {
  /** Collection (RDBCOLID), e.g. `NULLID`. */
  collection: string
  /** Package id (PKGID), e.g. `SYSSH200`. */
  packageId: string
  /**
   * Consistency token (PKGCNSTKN), e.g. `SYSLVL01`. DDM defines it as a byte
   * string, so it is sent as its 8 bytes (one per character, latin1), not in
   * the DDM CCSID. A procedure's package can have a binary token.
   */
  consistencyToken: string
  /** Section number (PKGSN), from 1. */
  section: number
}

/** DDM: RDBNAM, RDBCOLID and PKGID are 18 bytes, padded with spaces, at SQLAM 7+. */
const NAME_LENGTH = 18
const TOKEN_LENGTH = 8

/**
 * DDM: PKGNAMCSN (X'2113'), package name, consistency token and section
 * number. The fixed form has RDBNAM, RDBCOLID and PKGID in 18 bytes each,
 * padded with spaces, then PKGCNSTKN (8 bytes) and PKGSN (2 bytes). When a
 * name is longer than 18 bytes (a procedure's package named after a long
 * schema), SQLAM 7 uses the variable form: each name has a 2-byte length
 * before it, and shorter names are still padded to 18.
 */
export function writePkgnamcsn(
  w: DdmWriter,
  rdbnam: string,
  pkg: PackageSection,
  codec: Codec,
): DdmWriter {
  if (!Number.isInteger(pkg.section) || pkg.section < 1 || pkg.section > 0x7fff) {
    throw new RangeError(`section number ${pkg.section} is not 1-32767`)
  }
  const names = [rdbnam, pkg.collection, pkg.packageId].map((n) => nameBytes(n, codec))
  const variable = names.some((b) => b.length > NAME_LENGTH)
  w.begin(CP.PKGNAMCSN)
  for (const bytes of names) {
    if (variable) w.bytes(u16(bytes.length))
    w.bytes(bytes)
  }
  return w.bytes(tokenBytes(pkg.consistencyToken)).bytes(u16(pkg.section)).end()
}

/** PKGNAMCSN from the server (RSLSETRM's PKGSNLST), in either form. */
export function parsePkgnamcsn(obj: DdmObject, codec: Codec): PackageSection {
  const d = obj.data
  const fail = () =>
    new Db2ProtocolError(`PKGNAMCSN of ${d.length} bytes is not valid`, { offset: obj.offset })
  let pos = 0
  const name = (variable: boolean) => {
    const length = variable ? (d[pos]! << 8) | d[pos + 1]! : NAME_LENGTH
    if (variable) pos += 2
    if (pos + length > d.length) throw fail()
    const text = codec.decode(d, pos, pos + length).trimEnd()
    pos += length
    return text
  }
  const variable = d.length !== FIXED_LENGTH
  name(variable) // RDBNAM
  const collection = name(variable)
  const packageId = name(variable)
  if (pos + TOKEN_LENGTH + 2 !== d.length) throw fail()
  const consistencyToken = Buffer.from(d.subarray(pos, pos + TOKEN_LENGTH)).toString('latin1')
  pos += TOKEN_LENGTH
  return { collection, packageId, consistencyToken, section: (d[pos]! << 8) | d[pos + 1]! }
}

/** The fixed form: three 18-byte names, the token and the section number. */
const FIXED_LENGTH = 3 * NAME_LENGTH + TOKEN_LENGTH + 2

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff])

/** A name in the DDM CCSID, padded with spaces to at least 18 bytes. */
function nameBytes(value: string, codec: Codec): Uint8Array {
  const bytes = codec.encode(value)
  if (bytes.length > 255) throw new RangeError(`PKGNAMCSN name "${value}" is too long`)
  if (bytes.length >= NAME_LENGTH) return bytes
  return codec.encode(value.padEnd(NAME_LENGTH - bytes.length + value.length, ' '))
}

function tokenBytes(token: string): Buffer {
  const latin1 = [...token].every((c) => c.charCodeAt(0) <= 0xff)
  if (token.length !== TOKEN_LENGTH || !latin1) {
    throw new RangeError(`consistency token "${token}" is not ${TOKEN_LENGTH} bytes`)
  }
  return Buffer.from(token, 'latin1')
}
