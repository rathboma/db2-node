// DDM data objects carried in OBJDSSs: SQL text, parameter and row data,
// descriptors and communication areas (Open Group C116 and C114).
export const Objects = {
  /** FD:OCA descriptor. */
  FDODSC: 0x0010,
  /** Externalized FD:OCA data (LOB values sent outside the row). */
  EXTDTA: 0x146c,
  /** FD:OCA data. */
  FDODTA: 0x147a,
  /** Resynchronization reply data. */
  SYNCCRD: 0x1248,
  /** Sync point resync reply data. */
  SYNCRRD: 0x126d,
  /** SQL communications area reply data. */
  SQLCARD: 0x2408,
  /** SQL result set column information reply data. */
  SQLCINRD: 0x240b,
  /** SQL result set reply data. */
  SQLRSLRD: 0x240e,
  /** SQL descriptor area reply data. */
  SQLDARD: 0x2411,
  /** SQL program variable data (parameters). */
  SQLDTA: 0x2412,
  /** SQL data reply data (OUT parameters). */
  SQLDTARD: 0x2413,
  /** SQL statement text. */
  SQLSTT: 0x2414,
  /** Output override descriptor. */
  OUTOVR: 0x2415,
  /** SQL statement variable descriptions. */
  SQLSTTVRB: 0x2419,
  /** Query answer set description. */
  QRYDSC: 0x241a,
  /** Query answer set data. */
  QRYDTA: 0x241b,
  /** SQL statement attributes (cursor options for PRPSQLSTT). */
  SQLATTR: 0x2450,
  /** Piggy-backed session data (special register changes in replies). */
  PBSD: 0xc000,
  /** PBSD: isolation level. */
  PBSD_ISO: 0xc001,
  /** PBSD: current schema. */
  PBSD_SCHEMA: 0xc002,
} as const
