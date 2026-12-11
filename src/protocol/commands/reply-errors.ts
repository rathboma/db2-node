import { Db2AuthenticationError, Db2ReplyError, Db2SqlError } from '../../errors'
import type { AuthErrorCode, Db2Error } from '../../errors'
import { CP, codePointName } from '../ddm'
import type { SqlCa } from '../sql'
import type { ReplyMessage } from './reply-message'
import { encAlgName, secMecName } from './secmec'

// Reply messages are turned into errors here, in one place, so every command
// reports server failures the same way.

const DESCRIPTIONS: Record<number, string> = {
  [CP.RDBNFNRM]: 'database not found',
  [CP.RDBATHRM]: 'not authorized to access the database',
  [CP.RDBAFLRM]: 'database access failed',
  [CP.RDBACCRM]: 'database is already accessed on this connection',
  [CP.RDBNACRM]: 'database has not been accessed on this connection',
  [CP.CMDATHRM]: 'not authorized to run the command',
  [CP.RSCLMTRM]: 'server resource limit reached',
  [CP.MGRLVLRM]: 'server does not support the requested manager levels',
  [CP.MGRDEPRM]: 'manager dependency error',
  [CP.AGNPRMRM]: 'permanent server agent error',
  [CP.PRCCNVRM]: 'conversational protocol error',
  [CP.SYNTAXRM]: 'data stream syntax error',
  [CP.CMDNSPRM]: 'command not supported',
  [CP.PRMNSPRM]: 'parameter not supported',
  [CP.VALNSPRM]: 'parameter value not supported',
  [CP.OBJNSPRM]: 'object not supported',
  [CP.TRGNSPRM]: 'target not supported',
  [CP.CMDCHKRM]: 'command check failed',
  [CP.CMDVLTRM]: 'command violation',
  [CP.SQLERRRM]: 'SQL error',
  [CP.ABNUOWRM]: 'unit of work ended abnormally',
}

/** Reply messages whose SQLCA says what failed: reported as Db2SqlError. */
const SQL_REPLIES = new Set<number>([
  CP.SQLERRRM,
  CP.ABNUOWRM,
  CP.CMMRQSRM,
  CP.OPNQFLRM,
  CP.ENDQRYRM,
])

/**
 * The error for a reply message that reports a failure, with the SQLCA that
 * came with it, if any. `context` names what was being done, e.g.
 * `accessing database TESTDB`.
 */
export function replyError(reply: ReplyMessage, context: string, sqlca?: SqlCa): Db2Error {
  if (reply.codePoint === CP.SECCHKRM && reply.secchkcd !== undefined) {
    return authError(reply.secchkcd)
  }
  // SQLERRRM is how the server says an SQL statement failed: the SQLCA has the
  // details. ABNUOWRM (the server rolled back, e.g. -911) and CMMRQSRM (a
  // COMMIT statement refused, -426/-427), OPNQFLRM (cursor not opened) and
  // ENDQRYRM with SVRCOD 8 (a fetch failed, e.g. -801) carry one too.
  if (SQL_REPLIES.has(reply.codePoint) && sqlca && sqlca.sqlcode < 0) {
    return sqlError(sqlca, reply)
  }
  let what = DESCRIPTIONS[reply.codePoint] ?? 'request failed'
  if (reply.rdbnam && what.startsWith('database '))
    what = `database ${reply.rdbnam}${what.slice(8)}`
  const details: string[] = []
  if (reply.codpnt !== undefined)
    details.push(`about ${codePointName(reply.codpnt) ?? hex(reply.codpnt)}`)
  if (reply.prccnvcd !== undefined) details.push(`PRCCNVCD ${hex(reply.prccnvcd, 2)}`)
  if (reply.synerrcd !== undefined) details.push(`SYNERRCD ${hex(reply.synerrcd, 2)}`)
  if (sqlca) details.push(`SQLCODE ${sqlca.sqlcode}, SQLSTATE ${sqlca.sqlstate}`)
  const suffix = details.length > 0 ? ` (${details.join(', ')})` : ''
  return new Db2ReplyError(
    reply.name,
    reply.codePoint,
    `${context}: ${what}${suffix} [${reply.name}]`,
    {
      severity: reply.svrcod,
      diagnostic: reply.srvdgn,
      sqlcode: sqlca?.sqlcode,
      sqlstate: sqlca?.sqlstate,
    },
  )
}

/**
 * The error for an SQLCA with a negative SQLCODE, and the reply message that
 * came with it, if any.
 */
export function sqlError(sqlca: SqlCa, reply?: ReplyMessage): Db2SqlError {
  return new Db2SqlError({
    sqlcode: sqlca.sqlcode,
    sqlstate: sqlca.sqlstate,
    tokens: sqlca.tokens,
    sqlerrproc: sqlca.sqlerrproc,
    sqlerrd: sqlca.sqlerrd,
    reply: reply?.name,
    severity: reply?.svrcod,
  })
}

/** DDM SECCHKCD values and what they mean for the caller. */
const SECCHK_CODES: Record<number, [AuthErrorCode, string]> = {
  0x01: ['SECMEC_NOT_SUPPORTED', 'security mechanism not supported by the server'],
  0x0a: ['AUTH_FAILED', "the server's security service refused the user id or password"],
  0x0b: ['SECTKN_INVALID', 'security token missing or invalid'],
  0x0e: ['PASSWORD_EXPIRED', 'password expired'],
  0x0f: ['PASSWORD_INVALID', 'user id or password invalid'],
  0x10: ['PASSWORD_MISSING', 'password missing'],
  0x12: ['USER_MISSING', 'user id missing'],
  0x13: ['USER_INVALID', 'user id or password invalid'],
  0x14: ['USER_REVOKED', 'user id revoked'],
  0x15: ['NEW_PASSWORD_INVALID', 'new password invalid'],
}

/** The error for a non-zero security check code (SECCHKCD). */
export function authError(secchkcd: number): Db2AuthenticationError {
  const [code, text] = SECCHK_CODES[secchkcd] ?? ['AUTH_FAILED', 'authentication failed']
  return new Db2AuthenticationError(code, `${text} (SECCHKCD ${hex(secchkcd, 2)})`, { secchkcd })
}

/** Encryption algorithms offered and supported, when the cipher is what failed. */
export interface EncAlgMismatch {
  offered: readonly number[]
  supported: readonly number[]
}

/** No mechanism (or, for an encrypted one, no cipher) both sides support. */
export function secMecError(
  offered: readonly number[],
  supported: readonly number[],
  encalg?: EncAlgMismatch,
) {
  const ciphers = encalg
    ? `; for encryption the server supports ${encalg.supported.map(encAlgName).join(', ') || 'none'}, ` +
      `the driver ${encalg.offered.map(encAlgName).join(', ')}`
    : ''
  return new Db2AuthenticationError(
    'SECMEC_NOT_SUPPORTED',
    `server supports security mechanisms ${supported.map(secMecName).join(', ') || 'none'}; ` +
      `the driver can use ${offered.map(secMecName).join(', ')}${ciphers}`,
  )
}

function hex(n: number, width = 4): string {
  return `X'${n.toString(16).toUpperCase().padStart(width, '0')}'`
}
