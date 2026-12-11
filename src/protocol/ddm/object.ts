/** One `LL CP data` DDM object or parameter. */
export interface DdmObject {
  codePoint: number
  /** The object's data, after the LL/CP header and any extended length. */
  data: Uint8Array
  /** Offset of the LL field, relative to the start of the outermost parsed buffer. */
  offset: number
  /** Offset of `data`, on the same scale as `offset`. */
  dataOffset: number
  /** Bytes taken by the object, header included. */
  length: number
}

/** Size of the `LL CP` header. */
export const DDM_HEADER_LENGTH = 4
/** High bit of LL: the length is in the extended-length bytes that follow CP. */
export const DDM_EXTENDED = 0x8000
/** Largest object length that fits in LL without extended length. */
export const DDM_MAX_SHORT_LENGTH = 0x7fff
/**
 * LL for an object whose length is not known in advance (DDM layer B
 * streaming): its data runs to the end of the enclosing object or DSS.
 */
export const DDM_STREAMED_LENGTH = 0x8004
