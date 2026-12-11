// SQLTYPE codes from the SQLDA (SQLDARD), as Db2 defines them. Even codes
// are NOT NULL; the next odd code is the nullable form of the same type.

export const SqlType = {
  DATE: 384,
  TIME: 388,
  TIMESTAMP: 392,
  DATALINK: 396,
  BLOB: 404,
  CLOB: 408,
  DBCLOB: 412,
  VARCHAR: 448,
  CHAR: 452,
  LONG_VARCHAR: 456,
  NUL_TERMINATED_CHAR: 460,
  VARGRAPHIC: 464,
  GRAPHIC: 468,
  LONG_VARGRAPHIC: 472,
  FLOAT: 480,
  DECIMAL: 484,
  ZONED: 488,
  BIGINT: 492,
  INTEGER: 496,
  SMALLINT: 500,
  NUMERIC: 504,
  ROWID: 904,
  VARBINARY: 908,
  BINARY: 912,
  BLOB_LOCATOR: 960,
  CLOB_LOCATOR: 964,
  DBCLOB_LOCATOR: 968,
  RESULT_SET_LOCATOR: 972,
  XML: 988,
  DECFLOAT: 996,
  BOOLEAN: 2436,
  TIMESTAMP_WITH_TIME_ZONE: 2448,
} as const

const NAMES = new Map<number, string>(
  Object.entries(SqlType).map(([name, code]) => [code, name.replace(/_/g, ' ')]),
)
NAMES.set(SqlType.CHAR, 'CHARACTER')

/** CCSID that marks character data as binary (FOR BIT DATA). */
const BIT_DATA_CCSIDS = new Set([0, 65535])

/**
 * Db2 type name for an SQLTYPE, length and CCSID, as SYSCAT.COLUMNS spells
 * it, with `REAL` or `DOUBLE` for FLOAT and `FOR BIT DATA` added to binary
 * character types. Unknown codes are `SQLTYPE <n>`.
 */
export function sqlTypeName(sqlType: number, length: number, ccsid: number): string {
  const base = sqlType & ~1
  if (base === SqlType.FLOAT) return length === 4 ? 'REAL' : 'DOUBLE'
  const name = NAMES.get(base)
  if (!name) return `SQLTYPE ${sqlType}`
  const isChar = base === SqlType.CHAR || base === SqlType.VARCHAR || base === SqlType.LONG_VARCHAR
  return isChar && BIT_DATA_CCSIDS.has(ccsid) ? `${name} FOR BIT DATA` : name
}

/** True for the nullable (odd) form of an SQLTYPE. */
export const sqlTypeNullable = (sqlType: number) => (sqlType & 1) === 1
