import type { Codec } from '../../encoding'
import { Db2ProtocolError } from '../../errors'
import { CP, parameterMap, readParameters } from '../ddm'
import type { DdmObject } from '../ddm'
import type { PackageSection } from './pkgnamcsn'

/** PKGNAMCSN in its fixed form: RDBNAM, RDBCOLID, PKGID (18 each), PKGCNSTKN (8), PKGSN (2). */
const PKGNAMCSN_LENGTH = 64

/**
 * DDM: RSLSETRM (X'2219'), result sets returned by a CALL. Its PKGSNLST
 * names the package section of each result set's cursor, in order; CNTQRY
 * and CLSQRY for that result set use it.
 */
export function parseRslsetrm(obj: DdmObject, codec: Codec): PackageSection[] {
  if (obj.codePoint !== CP.RSLSETRM) {
    throw new Db2ProtocolError('expected RSLSETRM', { offset: obj.offset })
  }
  const list = parameterMap(obj).get(CP.PKGSNLST)
  if (!list) return []
  return readParameters(list)
    .filter((p) => p.codePoint === CP.PKGNAMCSN)
    .map((p) => parsePkgnamcsn(p, codec))
}

/** The fixed form of PKGNAMCSN. Names are in the DDM CCSID; the token is bytes (ASCII). */
export function parsePkgnamcsn(obj: DdmObject, codec: Codec): PackageSection {
  const d = obj.data
  if (d.length !== PKGNAMCSN_LENGTH) {
    throw new Db2ProtocolError(`PKGNAMCSN of ${d.length} bytes is not supported`, {
      offset: obj.offset,
    })
  }
  const name = (start: number) => codec.decode(d, start, start + 18).trimEnd()
  return {
    collection: name(18),
    packageId: name(36),
    consistencyToken: Buffer.from(d.subarray(54, 62)).toString('latin1'),
    section: (d[62]! << 8) | d[63]!,
  }
}

/**
 * DDM: SQLDTARD (X'2413'), output values of a CALL: an FDODSC describing
 * them and an FDODTA holding one row (SQLCA plus values).
 */
export function parseSqldtard(obj: DdmObject): { descriptor: Uint8Array; data: Uint8Array } {
  const params = parameterMap(obj)
  const descriptor = params.get(CP.FDODSC)
  const data = params.get(CP.FDODTA)
  if (!descriptor || !data) {
    throw new Db2ProtocolError('SQLDTARD needs FDODSC and FDODTA', { offset: obj.offset })
  }
  return { descriptor: descriptor.data, data: data.data }
}
