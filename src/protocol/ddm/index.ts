// DDM codec: `LL CP data` objects, their reader and writer, and code points.
export {
  DDM_EXTENDED,
  DDM_HEADER_LENGTH,
  DDM_MAX_SHORT_LENGTH,
  DDM_STREAMED_LENGTH,
} from './object'
export type { DdmObject } from './object'
export { DdmReader, readDdmObject, readDdmObjects, readParameters } from './reader'
export { DdmWriter } from './writer'
export { parameterMap, readU16, readU32, readU64, readU8, requireParameter } from './scalars'
export {
  CODE_POINT_NAMES,
  CP,
  Commands,
  Managers,
  Objects,
  Params,
  Replies,
  codePointName,
} from './codepoints'
export type { CodePointName } from './codepoints'
