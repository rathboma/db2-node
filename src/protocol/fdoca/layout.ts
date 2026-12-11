import { Db2ProtocolError } from '../../errors'
import { DRDA_TYPES } from './drda-types'
import type { CharSet, FieldKind } from './drda-types'

/** One field (column or parameter) of an FD:OCA row. */
export interface FieldDescriptor {
  /** DRDA type code as sent (odd when nullable). */
  drdaType: number
  nullable: boolean
  kind: FieldKind
  charset: CharSet
  /**
   * The descriptor's 2-byte length: bytes for numbers and fixed fields
   * (characters for fixed DBCS), the maximum for varying ones, and for a
   * LOB X'8000' plus the size of its length placeholder.
   */
  length: number
  /** DECIMAL and ZDECIMAL: digits (the length's first byte). */
  precision: number
  /** DECIMAL and ZDECIMAL: fraction digits (the length's second byte). */
  scale: number
}

/** The fields of one row, in order. */
export interface RowLayout {
  fields: FieldDescriptor[]
}

/** Build a field from a DRDA type code and its 2-byte length. */
export function fieldDescriptor(
  drdaType: number,
  length: number,
  offset?: number,
): FieldDescriptor {
  const type = DRDA_TYPES.get(drdaType & ~1)
  if (!type) {
    throw new Db2ProtocolError(
      `unsupported DRDA data type X'${drdaType.toString(16).padStart(2, '0')}'`,
      offset === undefined ? {} : { offset },
    )
  }
  const packed = type.kind === 'decimal' || type.kind === 'zoned'
  return {
    drdaType,
    nullable: (drdaType & 1) === 1,
    kind: type.kind,
    charset: type.charset,
    length,
    precision: packed ? length >> 8 : 0,
    scale: packed ? length & 0xff : 0,
  }
}
