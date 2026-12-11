import { Db2Error } from './db2-error'
import type { Db2ErrorOptions } from './db2-error'

/**
 * A broad category for common SQL failures, from the SQLSTATE, so callers can
 * branch without a table of SQLCODEs. `SQL_ERROR` covers everything else.
 */
export type SqlErrorCode =
  /** 42601 and friends: the statement does not parse. */
  | 'SYNTAX_ERROR'
  /** 42704: a table, view, schema or other object does not exist. */
  | 'UNDEFINED_OBJECT'
  /** 42703: a column does not exist. */
  | 'UNDEFINED_COLUMN'
  /** 42710: the object being created already exists. */
  | 'DUPLICATE_OBJECT'
  /** 42501, 42502: the user lacks a privilege. */
  | 'NOT_AUTHORIZED'
  /** 23505: a unique index or primary key would get a duplicate. */
  | 'DUPLICATE_KEY'
  /** Other class 23 states: NOT NULL, foreign key or check constraint. */
  | 'CONSTRAINT_VIOLATION'
  /** Class 22: a value is out of range, too long or cannot be converted. */
  | 'DATA_ERROR'
  /** 40001: deadlock or timeout; the unit of work was rolled back. */
  | 'ROLLED_BACK'
  /** 57033: deadlock or timeout without a rollback. */
  | 'LOCK_TIMEOUT'
  /** 57014: the statement was cancelled (cancel(), a timeout or an abort signal). */
  | 'CANCELLED'
  | 'SQL_ERROR'

const STATE_CODES: Record<string, SqlErrorCode> = {
  '42601': 'SYNTAX_ERROR',
  '42603': 'SYNTAX_ERROR',
  '42604': 'SYNTAX_ERROR',
  '42611': 'SYNTAX_ERROR',
  '42704': 'UNDEFINED_OBJECT',
  '42703': 'UNDEFINED_COLUMN',
  '42710': 'DUPLICATE_OBJECT',
  '42501': 'NOT_AUTHORIZED',
  '42502': 'NOT_AUTHORIZED',
  '23505': 'DUPLICATE_KEY',
  '40001': 'ROLLED_BACK',
  '57033': 'LOCK_TIMEOUT',
  '57014': 'CANCELLED',
}

/** The SqlErrorCode for an SQLSTATE. */
export function sqlErrorCode(sqlstate: string): SqlErrorCode {
  const exact = STATE_CODES[sqlstate]
  if (exact) return exact
  if (sqlstate.startsWith('23')) return 'CONSTRAINT_VIOLATION'
  if (sqlstate.startsWith('22')) return 'DATA_ERROR'
  return 'SQL_ERROR'
}

/**
 * `SQL0104N` for SQLCODE -104, `SQL0100W` for +100: the message id Db2's
 * tools print. Error ids end in N, warnings in W.
 */
export function sqlMessageId(sqlcode: number): string {
  const digits = String(Math.abs(sqlcode)).padStart(4, '0')
  return `SQL${digits}${sqlcode < 0 ? 'N' : 'W'}`
}

export interface SqlErrorOptions extends Db2ErrorOptions {
  sqlcode: number
  sqlstate: string
  /** Message tokens (SQLERRMC), in order. */
  tokens?: string[]
  /** Server routine that reported the error (SQLERRPROC). */
  sqlerrproc?: string
  /** SQLERRD1-6. */
  sqlerrd?: number[]
  /** Name of the DDM reply message that came with the SQLCA, e.g. `SQLERRRM`, if any. */
  reply?: string
  /** Severity code (SVRCOD) of that reply message. */
  severity?: number
  /**
   * The message text, when known (from SQLCAMESSAGE). Without it the message
   * is built from the SQLCODE, SQLSTATE and tokens.
   */
  text?: string
}

/**
 * The server could not run an SQL statement: it returned a negative SQLCODE.
 * `sqlcode`, `sqlstate` and `tokens` are as Db2 reports them; `code` groups
 * common SQLSTATEs.
 */
export class Db2SqlError extends Db2Error {
  readonly code: SqlErrorCode
  readonly sqlcode: number
  readonly sqlstate: string
  readonly tokens: string[]
  readonly sqlerrproc: string | undefined
  readonly sqlerrd: number[]
  readonly reply: string | undefined
  readonly severity: number | undefined
  /**
   * The server's message text (ConnectOptions.serverMessages), e.g.
   * `SQL0204N "X.Y" is an undefined name.`; it is then the message too.
   */
  serverMessage: string | undefined

  constructor(options: SqlErrorOptions) {
    super(sqlErrorMessage(options), options)
    this.code = sqlErrorCode(options.sqlstate)
    this.sqlcode = options.sqlcode
    this.sqlstate = options.sqlstate
    this.tokens = options.tokens ?? []
    this.sqlerrproc = options.sqlerrproc
    this.sqlerrd = options.sqlerrd ?? []
    this.reply = options.reply
    this.severity = options.severity
  }

  /** The message id, e.g. `SQL0104N`. */
  get messageId(): string {
    return sqlMessageId(this.sqlcode)
  }
}

function sqlErrorMessage(o: SqlErrorOptions): string {
  const id = sqlMessageId(o.sqlcode)
  if (o.text) return o.text
  const tokens = (o.tokens ?? []).filter((t) => t.length > 0)
  const detail = tokens.length > 0 ? ` Tokens: ${tokens.map((t) => `"${t}"`).join(', ')}.` : ''
  return `${id} SQLCODE=${o.sqlcode}, SQLSTATE=${o.sqlstate}.${detail}`
}
