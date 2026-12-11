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
// Late environmental descriptors (DRDA Vol. 1, "Overriding Descriptors")
// give fields a representation other than the session's, for example a
// Unicode column in an EBCDIC Db2 for z/OS subsystem:
//   MDD    X'78' id 0, 7 bytes: class, type, reference type, then the DRDA
//          type the following SDA describes
//   SDA    X'70' id = a local id (LID), 12 bytes: FD:OCA field type, CCSID
//          (4 bytes), character size, mode, length (2 bytes)
// An NGDA/CPT entry whose type byte is such a LID is a field of the MDD's
// DRDA type with the SDA's CCSID. Db2 LUW sends none for Unicode databases;
// an MDD before an NGDA or RLO without an SDA only labels it and is skipped.

const NGDA = 0x76
const CPT = 0x7f
const RLO = 0x71
const MDD = 0x78
const SDA = 0x70
const SQLDTAGRP = 0xd0
const ENTRY = 3
const MDD_LENGTH = 7
const SDA_LENGTH = 12
/** CCSID 65535: the field holds bytes, not characters. */
const BINARY_CCSID = 65535

/** A field representation defined by an MDD + SDA pair. */
interface Override {
  drdaType: number
  /** 0 when the SDA names none: the session's CCSID applies. */
  ccsid: number
}

/**
 * Parse a row descriptor (QRYDSC, or the FDODSC of SQLDTA/SQLDTARD) into the
 * row layout. `parts` are the descriptor objects in order, since a long one
 * can arrive in several.
 */
export function parseRowDescriptor(parts: readonly Uint8Array[] | Uint8Array): RowLayout {
  const data = parts instanceof Uint8Array ? parts : Buffer.concat(parts)
  const fields: FieldDescriptor[] = []
  const overrides = new Map<number, Override>()
  /** DRDA type from the last MDD, for an SDA right after it. */
  let mddType: number | undefined
  let inGroup = false
  let pos = 0
  while (pos < data.length) {
    const length = data[pos]!
    const type = data[pos + 1]
    if (length < 3 || type === undefined || pos + length > data.length) {
      throw new Db2ProtocolError(`bad FD:OCA triplet length ${length}`, { offset: pos })
    }
    const id = data[pos + 2]!
    const afterMdd = mddType
    mddType = undefined
    if (type === MDD && length === MDD_LENGTH) {
      mddType = data[pos + 6]!
    } else if (type === SDA) {
      if (afterMdd === undefined || length !== SDA_LENGTH) {
        throw new Db2ProtocolError('SDA triplet without an MDD before it', { offset: pos })
      }
      overrides.set(id, { drdaType: afterMdd, ccsid: readU32(data, pos + 4) })
    } else if (type === NGDA && id === SQLDTAGRP) {
      if (fields.length > 0) throw new Db2ProtocolError('second SQLDTAGRP', { offset: pos })
      inGroup = true
      readEntries(data, pos + 3, pos + length, fields, overrides)
    } else if (type === CPT && inGroup) {
      readEntries(data, pos + 3, pos + length, fields, overrides)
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

function readEntries(
  data: Uint8Array,
  start: number,
  end: number,
  out: FieldDescriptor[],
  overrides: ReadonlyMap<number, Override>,
) {
  if ((end - start) % ENTRY !== 0) {
    throw new Db2ProtocolError('FD:OCA field entries are not 3 bytes each', { offset: start })
  }
  for (let p = start; p < end; p += ENTRY) {
    const length = (data[p + 1]! << 8) | data[p + 2]!
    const override = overrides.get(data[p]!)
    out.push(override ? overridden(override, length, p) : fieldDescriptor(data[p]!, length, p))
  }
}

/** A field whose type and CCSID come from an MDD + SDA pair. */
function overridden(o: Override, length: number, offset: number): FieldDescriptor {
  const field = fieldDescriptor(o.drdaType, length, offset)
  if (o.ccsid === 0 || field.charset === 'binary') return field
  // Single-byte and mixed text tagged 65535 is bytes (FOR BIT DATA). Other
  // fields keep the CCSID and fail when read, as DBCS lengths count characters.
  const asBytes = field.kind === 'fixed' || field.kind === 'varying' || field.kind === 'lob'
  if (o.ccsid === BINARY_CCSID && asBytes && field.charset !== 'dbc') {
    return { ...field, charset: 'binary' }
  }
  return { ...field, ccsid: o.ccsid }
}

function readU32(b: Uint8Array, at: number): number {
  return ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0
}
