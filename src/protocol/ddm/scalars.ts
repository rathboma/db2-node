import { Db2ProtocolError } from '../../errors'
import { describeCodePoint } from '../../trace'
import { readParameters } from './reader'
import type { DdmObject } from './object'

// Typed readers for scalar DDM parameters. DDM numbers are big-endian
// whatever the server platform; only SQL data (FD:OCA) follows TYPDEFNAM.

function expectLength(obj: DdmObject, n: number) {
  if (obj.data.length !== n) {
    throw new Db2ProtocolError(
      `${describeCodePoint(obj.codePoint)} should have ${n} data bytes, has ${obj.data.length}`,
      { offset: obj.offset },
    )
  }
}

/** A 1-byte unsigned parameter. */
export function readU8(obj: DdmObject): number {
  expectLength(obj, 1)
  return obj.data[0]!
}

/** A 2-byte unsigned parameter, such as SVRCOD or a code point value. */
export function readU16(obj: DdmObject): number {
  expectLength(obj, 2)
  return (obj.data[0]! << 8) | obj.data[1]!
}

/** A 4-byte unsigned parameter, such as QRYBLKSZ. */
export function readU32(obj: DdmObject): number {
  expectLength(obj, 4)
  return Buffer.from(obj.data.buffer, obj.data.byteOffset, 4).readUInt32BE(0)
}

/** An 8-byte unsigned parameter, such as QRYINSID. */
export function readU64(obj: DdmObject): bigint {
  expectLength(obj, 8)
  return Buffer.from(obj.data.buffer, obj.data.byteOffset, 8).readBigUInt64BE(0)
}

/**
 * Parameters of a DDM object keyed by code point. A repeated parameter is a
 * Db2ProtocolError (DDM: SYNERRCD X'12', duplicate object present).
 */
export function parameterMap(obj: DdmObject): Map<number, DdmObject> {
  const map = new Map<number, DdmObject>()
  for (const param of readParameters(obj)) {
    if (map.has(param.codePoint)) {
      throw new Db2ProtocolError(
        `${describeCodePoint(obj.codePoint)} repeats ${describeCodePoint(param.codePoint)}`,
        { offset: param.offset },
      )
    }
    map.set(param.codePoint, param)
  }
  return map
}

/** A parameter that must be present in `parent`. */
export function requireParameter(
  params: Map<number, DdmObject>,
  codePoint: number,
  parent: DdmObject,
): DdmObject {
  const param = params.get(codePoint)
  if (!param) {
    throw new Db2ProtocolError(
      `${describeCodePoint(parent.codePoint)} is missing required ${describeCodePoint(codePoint)}`,
      { offset: parent.offset },
    )
  }
  return param
}
