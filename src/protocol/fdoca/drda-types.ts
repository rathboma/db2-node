// DRDA data types (DRDA Vol. 1, "DRDA Types"), the one-byte codes in FD:OCA
// descriptors such as QRYDSC and SQLDTA. Even codes are NOT NULL; the next
// odd code is the nullable form, whose value starts with a null indicator.

/** How a field's bytes are laid out and which decoder reads them. */
export type FieldKind =
  | 'integer'
  | 'float'
  | 'decimal'
  | 'zoned'
  | 'decfloat'
  | 'date'
  | 'time'
  | 'timestamp'
  | 'timestamptz'
  | 'fixed'
  | 'varying'
  | 'lob'
  | 'rowid'
  | 'boolean'

/** Which session CCSID character data uses: single-byte, double-byte, mixed, or none. */
export type CharSet = 'sbc' | 'dbc' | 'mbc' | 'binary'

export interface DrdaType {
  name: string
  kind: FieldKind
  charset: CharSet
}

/** Base (even) DRDA type code to its layout. */
export const DRDA_TYPES = new Map<number, DrdaType>([
  [0x02, { name: 'INTEGER', kind: 'integer', charset: 'binary' }],
  [0x04, { name: 'SMALL', kind: 'integer', charset: 'binary' }],
  [0x06, { name: '1BYTE_INT', kind: 'integer', charset: 'binary' }],
  [0x0a, { name: 'FLOAT8', kind: 'float', charset: 'binary' }],
  [0x0c, { name: 'FLOAT4', kind: 'float', charset: 'binary' }],
  [0x0e, { name: 'DECIMAL', kind: 'decimal', charset: 'binary' }],
  [0x10, { name: 'ZDECIMAL', kind: 'zoned', charset: 'binary' }],
  [0x16, { name: 'INTEGER8', kind: 'integer', charset: 'binary' }],
  [0x1e, { name: 'ROWID', kind: 'rowid', charset: 'binary' }],
  [0x20, { name: 'DATE', kind: 'date', charset: 'sbc' }],
  [0x22, { name: 'TIME', kind: 'time', charset: 'sbc' }],
  [0x24, { name: 'TIMESTAMP', kind: 'timestamp', charset: 'sbc' }],
  [0x26, { name: 'FIXBYTE', kind: 'fixed', charset: 'binary' }],
  [0x28, { name: 'VARBYTE', kind: 'varying', charset: 'binary' }],
  [0x2a, { name: 'LONGVARBYTE', kind: 'varying', charset: 'binary' }],
  [0x30, { name: 'FIXSBCS', kind: 'fixed', charset: 'sbc' }],
  [0x32, { name: 'VARSBCS', kind: 'varying', charset: 'sbc' }],
  [0x34, { name: 'LONGVARSBCS', kind: 'varying', charset: 'sbc' }],
  [0x36, { name: 'FIXDBCS', kind: 'fixed', charset: 'dbc' }],
  [0x38, { name: 'VARDBCS', kind: 'varying', charset: 'dbc' }],
  [0x3a, { name: 'LONGVARDBCS', kind: 'varying', charset: 'dbc' }],
  [0x3c, { name: 'FIXMIXED', kind: 'fixed', charset: 'mbc' }],
  [0x3e, { name: 'VARMIXED', kind: 'varying', charset: 'mbc' }],
  [0x40, { name: 'LONGVARMIXED', kind: 'varying', charset: 'mbc' }],
  // TIMESTAMP WITH TIME ZONE (Db2 for z/OS). No public DRDA document names its
  // code; X'B2' is what the z/OS emulator sends, not checked against a real z/OS.
  [0xb2, { name: 'TIMESTAMP_TZ', kind: 'timestamptz', charset: 'sbc' }],
  [0xba, { name: 'DECFLOAT', kind: 'decfloat', charset: 'binary' }],
  [0xbe, { name: 'BOOLEAN', kind: 'boolean', charset: 'binary' }],
  [0xc0, { name: 'BINARY', kind: 'fixed', charset: 'binary' }],
  [0xc2, { name: 'VARBINARY', kind: 'varying', charset: 'binary' }],
  [0xc6, { name: 'XML', kind: 'lob', charset: 'mbc' }],
  [0xc8, { name: 'LOBBYTES', kind: 'lob', charset: 'binary' }],
  [0xca, { name: 'LOBCSBCS', kind: 'lob', charset: 'sbc' }],
  [0xcc, { name: 'LOBCDBCS', kind: 'lob', charset: 'dbc' }],
  [0xce, { name: 'LOBCMIXED', kind: 'lob', charset: 'mbc' }],
])

export const drdaTypeName = (code: number) =>
  DRDA_TYPES.get(code & ~1)?.name ?? `X'${code.toString(16).padStart(2, '0')}'`
