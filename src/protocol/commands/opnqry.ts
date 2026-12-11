import { Db2ProtocolError } from '../../errors'
import { CP, parameterMap, readU16, readU64, readU8 } from '../ddm'
import type { DdmObject } from '../ddm'
import { DDM_TRUE } from './excsqlimm'
import { beginSectionCommand } from './section-command'
import type { SectionTarget } from './section-command'

/** Query block options shared by OPNQRY and CNTQRY. */
export interface BlockOptions {
  /** QRYBLKSZ: bytes per query block, 512 to 10 MiB. */
  blockSize: number
  /** MAXBLKEXT: extra blocks the server may send per request (0 none, -1 no limit). */
  extraBlocks: number
}

/** DDM: QRYCLSIMP X'01': close the cursor when the last row has been sent. */
const QRYCLSIMP_YES = 0x01

/**
 * DDM: OPNQRY (X'200C'), open a cursor on the query prepared in a section.
 * Parameter values follow as SQLDTA (and EXTDTA) objects. The server
 * answers OPNQRYRM, QRYDSC and the first QRYDTA block(s), or OPNQFLRM and
 * an SQLCARD when it cannot open the cursor.
 */
export function buildOpnqry(target: SectionTarget, blocks: BlockOptions): Buffer {
  return writeBlockOptions(beginSectionCommand(CP.OPNQRY, target), blocks)
    .paramU8(CP.QRYCLSIMP, QRYCLSIMP_YES)
    .end()
    .finish()
}

export function writeBlockOptions<W extends ReturnType<typeof beginSectionCommand>>(
  w: W,
  blocks: BlockOptions,
): W {
  checkBlockOptions(blocks)
  w.paramU32(CP.QRYBLKSZ, blocks.blockSize)
  if (blocks.extraBlocks !== 0) w.paramU16(CP.MAXBLKEXT, blocks.extraBlocks & 0xffff)
  return w
}

/** DDM limits: QRYBLKSZ 512 bytes to 10 MiB, MAXBLKEXT -1 to 32767. */
export function checkBlockOptions({ blockSize, extraBlocks }: BlockOptions): void {
  if (!Number.isInteger(blockSize) || blockSize < 512 || blockSize > 10 * 1024 * 1024) {
    throw new RangeError(`query block size ${blockSize} is not 512 to 10485760 bytes`)
  }
  if (!Number.isInteger(extraBlocks) || extraBlocks < -1 || extraBlocks > 0x7fff) {
    throw new RangeError(`extra query blocks ${extraBlocks} is not -1 to 32767`)
  }
}

export interface OpenQueryReply {
  /** QRYINSID: names this instance of the cursor in CNTQRY and CLSQRY. */
  instance: bigint
  /** QRYPRCTYP: LMTBLKPRC (rows packed in blocks) or FIXROWPRC (one row per request). */
  protocol: number | undefined
  /** SQLCSRHLD: the cursor stays open across commits. */
  held: boolean
}

/** DDM: OPNQRYRM (X'2205'), open query complete. */
export function parseOpnqryrm(obj: DdmObject): OpenQueryReply {
  if (obj.codePoint !== CP.OPNQRYRM) {
    throw new Db2ProtocolError('expected OPNQRYRM', { offset: obj.offset })
  }
  const params = parameterMap(obj)
  const id = params.get(CP.QRYINSID)
  const type = params.get(CP.QRYPRCTYP)
  const hold = params.get(CP.SQLCSRHLD)
  return {
    instance: id ? readU64(id) : 0n,
    protocol: type ? readU16(type) : undefined,
    held: hold ? readU8(hold) === DDM_TRUE : false,
  }
}
