import { CP, DdmWriter } from '../ddm'
import { encodeCell } from '../fdoca'
import type { FieldDescriptor } from '../fdoca'
import { TypedParameter } from '../../types'
import { parameterField } from './parameter-fields'
import type { ColumnDescriptor } from './sqldard'

export interface EncodedParameters {
  /** The SQLDTA object (FDODSC + FDODTA), for an OBJDSS after EXCSQLSTT or OPNQRY. */
  sqldta: Buffer
  /**
   * EXTDTA objects with LOB values, each for its own OBJDSS after the
   * SQLDTA, in order. A streamed value is the EXTDTA's opening bytes (length
   * X'8004': it runs to the end of its DSS) and the stream of its data.
   */
  extdta: Array<Buffer | StreamedExtdta>
  /** The fields the values were sent as. */
  fields: FieldDescriptor[]
}

export interface StreamedExtdta {
  prefix: Buffer
  stream: AsyncIterable<Uint8Array>
}

export interface SqldtaOptions {
  /**
   * Byte order of the numbers: the driver's own, as it declared in ACCRDB
   * TYPDEFNAM (QTDSQLX86, little-endian), not the server's. DRDA has the
   * receiver convert, so parameters to a big-endian Db2 for z/OS stay
   * little-endian. Take it from `session.sql.parameters`.
   */
  littleEndian: boolean
}

const NGDA_SQLDTAGRP = [0x76, 0xd0]
/** RLO: SQLDTA (X'E4') is one SQLDTAGRP. */
const RLO_SQLDTA = [0x06, 0x71, 0xe4, 0xd0, 0x00, 0x01]
const FIELDS_PER_TRIPLET = 84

/**
 * Build SQLDTA for one row of parameter values (DRDA: SQLDTA = FDODSC +
 * FDODTA). `described` are the parameter descriptors from DSCSQLSTT, when
 * known; values are converted to those types. `typed()` values and, without
 * a description, the JS type pick the type otherwise. Every field is sent
 * nullable; `null` and `undefined` are SQL NULL. Character data is UTF-8.
 */
export function encodeSqldta(
  values: readonly unknown[],
  described: readonly ColumnDescriptor[] | undefined,
  options: SqldtaOptions,
): EncodedParameters {
  if (described && described.length !== values.length) {
    throw new RangeError(
      `the statement has ${described.length} parameters, ${values.length} values given`,
    )
  }
  const fields = values.map((v, i) => {
    try {
      return parameterField(v, described?.[i])
    } catch (err) {
      throw parameterError(err, i)
    }
  })
  const cells: Buffer[] = [Buffer.of(0)] // SQLDTAGRP null indicator: present
  const extdta: Array<Buffer | StreamedExtdta> = []
  values.forEach((raw, i) => {
    const value = raw instanceof TypedParameter ? raw.value : raw
    if (value === null || value === undefined) {
      cells.push(Buffer.of(0xff))
      return
    }
    let encoded
    try {
      encoded = encodeCell(fields[i]!, value, options.littleEndian)
    } catch (err) {
      throw parameterError(err, i)
    }
    cells.push(Buffer.of(0), encoded.cell)
    if (encoded.lobData) extdta.push(extdtaObject(encoded.lobData))
    if (encoded.lobStream)
      extdta.push({ prefix: Buffer.from(STREAMED_EXTDTA), stream: encoded.lobStream })
  })
  const sqldta = new DdmWriter()
    .begin(CP.SQLDTA)
    .begin(CP.FDODSC)
    .bytes(descriptor(fields))
    .end()
    .begin(CP.FDODTA)
    .bytes(Buffer.concat(cells))
    .end()
    .end()
    .finish()
  return { sqldta, extdta, fields }
}

/** FDODSC: NGDA (and CPT) triplets naming each field, then the row layout. */
export function descriptor(fields: readonly FieldDescriptor[]): Buffer {
  const parts: number[] = []
  for (let i = 0; i === 0 || i < fields.length; i += FIELDS_PER_TRIPLET) {
    const chunk = fields.slice(i, i + FIELDS_PER_TRIPLET)
    parts.push(3 + chunk.length * 3, ...(i === 0 ? NGDA_SQLDTAGRP : [0x7f, 0x00]))
    for (const f of chunk) parts.push(f.drdaType, f.length >> 8, f.length & 0xff)
  }
  parts.push(...RLO_SQLDTA)
  return Buffer.from(parts)
}

/** EXTDTA of unknown length (LL X'8004'), then the null indicator: the data follows to the DSS end. */
const STREAMED_EXTDTA = Buffer.of(0x80, 0x04, CP.EXTDTA >> 8, CP.EXTDTA & 0xff, 0x00)

/** EXTDTA for a (nullable) LOB parameter: a null indicator, then the value. */
function extdtaObject(data: Buffer): Buffer {
  return new DdmWriter().begin(CP.EXTDTA).u8(0).bytes(data).end().finish()
}

function parameterError(err: unknown, index: number): unknown {
  if (err instanceof TypeError || err instanceof RangeError) {
    err.message = `parameter ${index + 1}: ${err.message}`
  }
  return err
}
