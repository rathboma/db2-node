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
  /**
   * CCSID of this field's character data when a late descriptor (SDA) gave
   * it one that differs from the session's; unset otherwise.
   */
  ccsid?: number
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
  if (!validLength(type.kind, length)) {
    throw new Db2ProtocolError(
      `${type.name} with length X'${length.toString(16)}'`,
      offset === undefined ? {} : { offset },
    )
  }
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

const FIXED_SIZES: Partial<Record<FieldKind, number[]>> = {
  integer: [1, 2, 4, 8],
  float: [4, 8],
  decfloat: [8, 16],
  boolean: [1],
}

/** Reject descriptor lengths the cell decoders cannot read safely. */
function validLength(kind: FieldKind, length: number): boolean {
  const sizes = FIXED_SIZES[kind]
  if (sizes) return sizes.includes(length)
  if (kind === 'decimal' || kind === 'zoned') {
    const precision = length >> 8
    return precision >= 1 && precision <= 31 && (length & 0xff) <= precision
  }
  if (kind === 'lob')
    return (length & 0x8000) !== 0 && (length & 0x7fff) >= 1 && (length & 0x7fff) <= 9
  return true
}
