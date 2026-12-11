import { sqlMessageId } from '../errors'
import type { SqlCa } from '../protocol/sql'

/** A condition the server reported with a positive SQLCODE: the statement still ran. */
export interface SqlWarning {
  sqlcode: number
  sqlstate: string
  /** e.g. `SQL0513W`. */
  messageId: string
  tokens: string[]
}

/** The outcome of a statement that returns no rows. */
export interface ExecuteResult {
  /**
   * Rows inserted, updated or deleted (SQLERRD3). 0 for DDL and other
   * statements that change no rows.
   */
  rowCount: number
  warnings: SqlWarning[]
}

/** SQLCODE +100: no row was found, which is not worth a warning. */
const NOT_FOUND = 100

/** Warnings in an SQLCA: a positive SQLCODE other than +100. */
export function warningsOf(sqlca: SqlCa | undefined): SqlWarning[] {
  if (!sqlca || sqlca.sqlcode <= 0 || sqlca.sqlcode === NOT_FOUND) return []
  return [
    {
      sqlcode: sqlca.sqlcode,
      sqlstate: sqlca.sqlstate,
      messageId: sqlMessageId(sqlca.sqlcode),
      tokens: sqlca.tokens,
    },
  ]
}

/** The ExecuteResult for a statement's SQLCA. */
export function executeResult(sqlca: SqlCa | undefined): ExecuteResult {
  return { rowCount: Math.max(0, sqlca?.sqlerrd[2] ?? 0), warnings: warningsOf(sqlca) }
}
