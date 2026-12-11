import { LOB_PLACEHOLDER, fieldDescriptor } from '../fdoca'
import type { FieldDescriptor } from '../fdoca'
import { SqlType, TypedParameter, isLobSource, parseDecimal, timestampLength } from '../../types'
import type { ParameterTypeName } from '../../types'
import type { ColumnDescriptor } from './sqldard'

/** Longest value a VAR type carries; longer values go as LOBs in EXTDTA. */
export const MAX_VARYING = 0x7fff
const LOB_LENGTH = LOB_PLACEHOLDER

const field = (code: number, length: number) => fieldDescriptor(code | 1, length)

const INTEGER = () => field(0x02, 4)
const BIGINT = () => field(0x16, 8)
const DOUBLE = () => field(0x0a, 8)
const SMALLINT = () => field(0x04, 2)
const text = (bytes: number) =>
  bytes > MAX_VARYING ? field(0xce, LOB_LENGTH) : field(0x3e, MAX_VARYING)
const binary = (bytes: number) =>
  bytes > MAX_VARYING ? field(0xc8, LOB_LENGTH) : field(0x28, MAX_VARYING)

/** A stream's length is unknown: it always goes as a LOB. */
const byteLength = (v: unknown) =>
  typeof v === 'string'
    ? Buffer.byteLength(v, 'utf8')
    : v instanceof Uint8Array
      ? v.length
      : isLobSource(v)
        ? Infinity
        : 0

const LOB_TYPES: ReadonlySet<number> = new Set([
  SqlType.BLOB,
  SqlType.CLOB,
  SqlType.DBCLOB,
  SqlType.XML,
])

/**
 * The FD:OCA field to send a parameter as. A `typed()` value decides for
 * itself; otherwise the described parameter type (DSCSQLSTT) decides, and
 * without one the JS type does. All fields are nullable.
 */
export function parameterField(value: unknown, described?: ColumnDescriptor): FieldDescriptor {
  if (value instanceof TypedParameter) return typedField(value)
  if (described) {
    const f = describedField(described, value)
    if (f) return f
  }
  return inferredField(value)
}

function describedField(d: ColumnDescriptor, value: unknown): FieldDescriptor | undefined {
  if (isLobSource(value) && !LOB_TYPES.has(d.sqlType)) {
    throw new TypeError(`a stream can only be sent to a LOB parameter, not ${d.typeName}`)
  }
  switch (d.sqlType) {
    case SqlType.SMALLINT:
      return SMALLINT()
    case SqlType.INTEGER:
      return INTEGER()
    case SqlType.BIGINT:
      return BIGINT()
    case SqlType.FLOAT:
      return d.length === 4 ? field(0x0c, 4) : DOUBLE()
    case SqlType.DECIMAL:
    case SqlType.NUMERIC:
    case SqlType.ZONED:
      return field(0x0e, (d.precision << 8) | d.scale)
    case SqlType.DECFLOAT:
      return field(0xba, d.length === 8 ? 8 : 16)
    case SqlType.BOOLEAN:
      return field(0xbe, 1)
    case SqlType.DATE:
      return field(0x20, 10)
    case SqlType.TIME:
      return field(0x22, 8)
    case SqlType.TIMESTAMP:
      return field(0x24, d.length)
    case SqlType.TIMESTAMP_WITH_TIME_ZONE:
      // As VARCHAR text, which Db2 casts: the DRDA code for the type is unconfirmed.
      return { ...field(0x3e, MAX_VARYING), kind: 'timestamptz' }
    case SqlType.BINARY:
    case SqlType.VARBINARY:
    case SqlType.BLOB:
    case SqlType.ROWID:
      return binary(byteLength(value))
    case SqlType.CHAR:
    case SqlType.VARCHAR:
    case SqlType.LONG_VARCHAR:
      if (d.ccsid === 0 || d.ccsid === 0xffff) return binary(byteLength(value))
      return value instanceof Uint8Array ? binary(value.length) : text(byteLength(value))
    case SqlType.GRAPHIC:
    case SqlType.VARGRAPHIC:
    case SqlType.LONG_VARGRAPHIC:
    case SqlType.CLOB:
    case SqlType.DBCLOB:
    case SqlType.XML:
      return text(byteLength(value))
    default:
      return undefined
  }
}

function inferredField(value: unknown): FieldDescriptor {
  if (typeof value === 'number') {
    // Integers past 2**53 are already rounded: send them as the double they are.
    if (!Number.isSafeInteger(value)) return DOUBLE()
    return value >= -0x80000000 && value <= 0x7fffffff ? INTEGER() : BIGINT()
  }
  if (typeof value === 'bigint') return BIGINT()
  if (typeof value === 'boolean') return SMALLINT()
  if (value instanceof Date) return field(0x24, timestampLength(3))
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return binary(value instanceof ArrayBuffer ? value.byteLength : value.length)
  }
  // A stream of unknown content: BLOB, unless typed('CLOB', ...) says otherwise.
  if (isLobSource(value)) return binary(Infinity)
  // Strings, and null or undefined with nothing better to go on.
  return text(typeof value === 'string' ? byteLength(value) : 0)
}

/** Db2's largest DECIMAL precision. */
const MAX_PRECISION = 31

function decimalField(value: unknown, precision = MAX_PRECISION, scale?: number) {
  const s = scale ?? (value == null ? 0 : parseDecimal(value).fraction.length)
  if (!Number.isInteger(precision) || precision < 1 || precision > MAX_PRECISION) {
    throw new RangeError(`DECIMAL precision ${precision} is not between 1 and ${MAX_PRECISION}`)
  }
  if (!Number.isInteger(s) || s < 0 || s > precision) {
    throw new RangeError(
      scale === undefined
        ? `${s} fraction digits do not fit DECIMAL(${precision}); pass a smaller scale`
        : `DECIMAL scale ${s} is not between 0 and the precision ${precision}`,
    )
  }
  return field(0x0e, (precision << 8) | s)
}

function typedField(p: TypedParameter): FieldDescriptor {
  const { value, options: o } = p
  if (isLobSource(value) && p.type !== 'BLOB' && p.type !== 'CLOB' && p.type !== 'XML') {
    throw new TypeError(`a stream can only be sent as BLOB, CLOB or XML, not ${p.type}`)
  }
  const builders: Record<ParameterTypeName, () => FieldDescriptor> = {
    SMALLINT,
    INTEGER,
    BIGINT,
    REAL: () => field(0x0c, 4),
    DOUBLE,
    DECIMAL: () => decimalField(value, o.precision, o.scale),
    DECFLOAT: () => field(0xba, o.digits === 16 ? 8 : 16),
    VARCHAR: () => text(byteLength(value)),
    CLOB: () => field(0xce, LOB_LENGTH),
    XML: () => field(0xce, LOB_LENGTH),
    VARBINARY: () => binary(byteLength(value)),
    BLOB: () => field(0xc8, LOB_LENGTH),
    DATE: () => field(0x20, 10),
    TIME: () => field(0x22, 8),
    TIMESTAMP: () => field(0x24, timestampLength(o.scale ?? 6)),
    BOOLEAN: () => field(0xbe, 1),
  }
  return builders[p.type]()
}
