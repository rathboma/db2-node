// How the driver represents the data it sends. DRDA is "receiver makes
// right": ACCRDB's TYPDEFNAM and TYPDEFOVR describe the requester's data
// (statement text, parameters) and ACCRDBRM's the server's (rows, SQLCAs),
// so on Db2 for z/OS or IBM i the two differ and each direction is encoded
// with its own.

/** The driver's data representation, sent in ACCRDB. */
export const REQUESTER_DATA = {
  /** Little-endian integers and IEEE floats, as Db2 LUW on x86 uses. */
  typdefnam: 'QTDSQLX86',
  littleEndian: true,
  /** Character data in UTF-8 (single and mixed byte) and UTF-16 (double byte), as JCC asks. */
  ccsids: { sbc: 1208, dbc: 1200, mbc: 1208 },
} as const
