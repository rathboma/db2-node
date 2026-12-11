import type { AccrdbReply, ManagerLevels, ServerAttributes } from '../protocol/commands'

/** What the driver learned about the server while connecting. */
export interface ServerProfile {
  /** The database (RDBNAM) the session accessed. */
  database: string
  /** Product id from ACCRDBRM, e.g. `SQL11058`. */
  productId: string
  /** Product family from the product id: `SQL` is Db2 LUW, `DSN` Db2 for z/OS, `QSQ` Db2 for i. */
  product: 'LUW' | 'ZOS' | 'IBMI' | 'UNKNOWN'
  /** Version from the product id, e.g. `11.5.8`. */
  version: string
  /** Server class, e.g. `QDB2/LINUXX8664`. */
  serverClass: string | undefined
  /** Server instance name (SRVNAM). */
  serverName: string | undefined
  /** Manager levels the server agreed to in EXCSATRD. */
  managers: ManagerLevels
  /** Data representation for SQL data, e.g. `QTDSQLX86`. */
  typdefnam: string
  /** True when numbers in SQL data are little-endian (`QTDSQLX86`, `QTDSQLVAX`). */
  littleEndian: boolean
  /**
   * True when REAL and DOUBLE in SQL data are System/370 hexadecimal floats
   * (`QTDSQL370`, Db2 for z/OS) rather than IEEE 754. Pass it to `RowDecoder`.
   */
  hexFloat: boolean
  /** CCSIDs the server uses for character data in this session. */
  ccsids: { sbc: number | undefined; dbc: number | undefined; mbc: number | undefined }
  /** CCSID of DDM character parameters after EXCSAT: 500 (EBCDIC) or 1208 (UTF-8). */
  ddmCcsid: number
  /** Interrupt token for cancelling requests (RDBINTTKN), when the server sent one. */
  interruptToken: Uint8Array | undefined
}

/** TYPDEFNAMs whose integers and floats are little-endian. */
const LITTLE_ENDIAN_TYPDEFS = new Set(['QTDSQLX86', 'QTDSQLVAX'])
/** DRDA's System/370 environment: big-endian integers, hexadecimal floats, EBCDIC. */
const HEX_FLOAT_TYPDEF = 'QTDSQL370'

export function buildServerProfile(
  attrs: ServerAttributes,
  accrdb: AccrdbReply,
  ddmCcsid: number,
  database: string,
): ServerProfile {
  return {
    database,
    productId: accrdb.prdid,
    product: productFamily(accrdb.prdid),
    version: productVersion(accrdb.prdid),
    serverClass: attrs.srvclsnm,
    serverName: attrs.srvnam,
    managers: attrs.managers,
    typdefnam: accrdb.typdefnam,
    littleEndian: LITTLE_ENDIAN_TYPDEFS.has(accrdb.typdefnam),
    hexFloat: accrdb.typdefnam === HEX_FLOAT_TYPDEF,
    ccsids: { sbc: accrdb.typdefovr.sbc, dbc: accrdb.typdefovr.dbc, mbc: accrdb.typdefovr.mbc },
    ddmCcsid,
    interruptToken: accrdb.rdbinttkn,
  }
}

/**
 * Guess the byte order of a server from its class name (SRVCLSNM), for
 * replies that come before ACCRDBRM names its TYPDEFNAM: Db2 LUW on x86
 * (`QDB2/LINUXX8664`, `QDB2/NT64`) and little-endian Power
 * (`QDB2/LINUXPPC64LE`) are little-endian; AIX, z/OS, IBM i and Linux on Z
 * are big-endian.
 */
export function classIsLittleEndian(srvclsnm: string | undefined): boolean {
  if (!srvclsnm) return true
  return /X86|X8664|AMD64|NT|WIN|LE$/i.test(srvclsnm.split('/').pop() ?? '')
}

function productFamily(prdid: string): ServerProfile['product'] {
  switch (prdid.slice(0, 3)) {
    case 'SQL':
      return 'LUW'
    case 'DSN':
      return 'ZOS'
    case 'QSQ':
      return 'IBMI'
    default:
      return 'UNKNOWN'
  }
}

/**
 * `pppvvrrm` to `vv.rr.m`: SQL11058 is 11.5.8 (LUW writes the release as
 * `05`, z/OS as `01` and so on), so leading zeros are dropped.
 */
export function productVersion(prdid: string): string {
  const m = /^[A-Z]{3}(\d{2})(\d{2})(\d)$/.exec(prdid)
  if (!m) return prdid
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`
}
