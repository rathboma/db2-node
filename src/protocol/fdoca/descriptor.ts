import { Db2ProtocolError } from '../../errors'
import { fieldDescriptor } from './layout'
import type { FieldDescriptor, RowLayout } from './layout'

// FD:OCA triplets (DRDA Vol. 1 and FD:OCA, C115): each is a length byte,
// a type byte and an id byte, then data. A row descriptor such as QRYDSC
// or an SQLDTA's FDODSC holds:
//   NGDA   X'76' id X'D0' (SQLDTAGRP): one 3-byte entry per field,
//          a DRDA type code then a 2-byte big-endian length
//   CPT    X'7F': more entries for the previous NGDA (a triplet holds 84)
//   RLO    X'71': row layout, SQLCADTA (X'E0') = SQLCAGRP + SQLDTAGRP,
//          SQLDTARD (X'F0') = SQLCADTA repeated
// Late descriptors (MDD X'78' and SDA X'70', which give a column its own
// CCSID) are not sent by Db2 LUW for Unicode databases and are not
// supported yet.

const NGDA = 0x76
const CPT = 0x7f
const RLO = 0x71
const SQLDTAGRP = 0xd0
const ENTRY = 3

/**
 * Parse a row descriptor (QRYDSC, or the FDODSC of SQLDTA/SQLDTARD) into the
 * row layout. `parts` are the descriptor objects in order, since a long one
 * can arrive in several.
 */
export function parseRowDescriptor(parts: readonly Uint8Array[] | Uint8Array): RowLayout {
  const data = parts instanceof Uint8Array ? parts : Buffer.concat(parts)
  const fields: FieldDescriptor[] = []
  let inGroup = false
  let pos = 0
  while (pos < data.length) {
    const length = data[pos]!
    const type = data[pos + 1]
    if (length < 3 || type === undefined || pos + length > data.length) {
      throw new Db2ProtocolError(`bad FD:OCA triplet length ${length}`, { offset: pos })
    }
    const id = data[pos + 2]!
    if (type === NGDA && id === SQLDTAGRP) {
      if (fields.length > 0) throw new Db2ProtocolError('second SQLDTAGRP', { offset: pos })
      inGroup = true
      readEntries(data, pos + 3, pos + length, fields)
    } else if (type === CPT && inGroup) {
      readEntries(data, pos + 3, pos + length, fields)
    } else if (type === RLO) {
      inGroup = false
    } else {
      throw new Db2ProtocolError(
        `unsupported FD:OCA triplet type X'${type.toString(16)}' id X'${id.toString(16)}'`,
        { offset: pos },
      )
    }
    pos += length
  }
  return { fields }
}

function readEntries(data: Uint8Array, start: number, end: number, out: FieldDescriptor[]) {
  if ((end - start) % ENTRY !== 0) {
    throw new Db2ProtocolError('FD:OCA field entries are not 3 bytes each', { offset: start })
  }
  for (let p = start; p < end; p += ENTRY) {
    out.push(fieldDescriptor(data[p]!, (data[p + 1]! << 8) | data[p + 2]!, p))
  }
}
