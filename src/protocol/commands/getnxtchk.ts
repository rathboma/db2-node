import { Db2ProtocolError } from '../../errors'
import { CP, parameterMap, readU8 } from '../ddm'
import type { DdmObject } from '../ddm'
import { DDM_TRUE } from './excsqlimm'
import { beginSectionCommand } from './section-command'
import type { SectionTarget } from './section-command'

// GETNXTCHK reads a LOB value the server left on its side as a progressive
// reference (DYNDTAFMT, LOB status X'03'), one chunk per request. The
// layout below is what IBM's JDBC driver sends to Db2 11.5 and what Db2
// answers, as recorded; the parameter names GETNXTOPT, GETNXTFST and ENDDTA
// are this driver's labels for X'214D', X'2162' and X'2164'.

/** X'214D' value IBM's JDBC driver sends. */
const GETNXTOPT_VALUE = 0x03

export interface GetNextChunk {
  /** The cursor that returned the reference. */
  instance: bigint
  /** The 8-byte progressive reference from the row. */
  reference: Uint8Array
  /** Most bytes the reply may carry. */
  maxBytes: number
  /** True for the first chunk of this reference. */
  first: boolean
}

/**
 * DDM: GETNXTCHK (X'2015'), fetch the next chunk of a LOB value by
 * progressive reference. The server answers with one EXTDTA (a null
 * indicator, then up to `maxBytes` bytes of the value) and ENDDTARM, which
 * says whether the value has more; or an SQLCARD when the reference is no
 * longer valid.
 */
export function buildGetnxtchk(target: SectionTarget, request: GetNextChunk): Buffer {
  if (request.reference.length !== 8) {
    throw new Db2ProtocolError(
      `a progressive reference has 8 bytes, not ${request.reference.length}`,
    )
  }
  const w = beginSectionCommand(CP.GETNXTCHK, target)
    .paramU64(CP.QRYINSID, request.instance)
    .paramU8(CP.GETNXTOPT, GETNXTOPT_VALUE)
    .param(CP.GETNXTREF, request.reference)
    .paramU64(CP.GETNXTLEN, BigInt(request.maxBytes))
  if (request.first) w.paramU8(CP.GETNXTFST, DDM_TRUE)
  return w.end().finish()
}

/** DDM: ENDDTARM (X'2214'): true when the chunk it ends was the value's last. */
export function parseEnddtarm(obj: DdmObject): { last: boolean } {
  if (obj.codePoint !== CP.ENDDTARM) {
    throw new Db2ProtocolError('expected ENDDTARM', { offset: obj.offset })
  }
  const end = parameterMap(obj).get(CP.ENDDTA)
  return { last: end ? readU8(end) === DDM_TRUE : false }
}

/** One chunk of a LOB value from the replies to GETNXTCHK. */
export interface LobChunk {
  data: Buffer
  /** The server says the value has no more data. */
  last: boolean
}

/**
 * Read the EXTDTA and ENDDTARM that answer GETNXTCHK. For a nullable
 * column the EXTDTA starts with a null indicator, which must say "not
 * null" (Db2 11.5 sends none for a NOT NULL column). Check the replies for
 * errors first: without an ENDDTARM this throws Db2ProtocolError.
 */
export function parseLobChunk(replies: readonly DdmObject[], nullable: boolean): LobChunk {
  const extdta = replies.find((o) => o.codePoint === CP.EXTDTA)
  const end = replies.find((o) => o.codePoint === CP.ENDDTARM)
  if (!end) throw new Db2ProtocolError('GETNXTCHK was not answered with ENDDTARM')
  const data = extdta?.data ?? new Uint8Array(0)
  if (nullable && data.length > 0 && data[0] !== 0) {
    throw new Db2ProtocolError('GETNXTCHK chunk has a null indicator set', {
      offset: extdta!.offset,
    })
  }
  const body = data.subarray(nullable ? Math.min(1, data.length) : 0)
  // A view, not a copy: the chunk is most of its frame anyway.
  return {
    data: Buffer.from(body.buffer, body.byteOffset, body.length),
    last: parseEnddtarm(end).last,
  }
}
