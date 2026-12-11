import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import { buildOpnqry, buildPrpsqlstt } from '../protocol/commands'
import type { ColumnDescriptor } from '../protocol/sql'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'
import { Cursor } from './cursor'
import { readDescription } from './describe'
import { executeImmediate } from './execute-immediate'
import { Db2Error } from '../errors'
import { blockOptions, checkQueryOptions } from './options'
import type { QueryOptions } from './options'
import { PreparedStatement, openedCursor, sectionTarget, sqlText } from './prepared-statement'
import { warningsOf } from './result'
import type { ExecuteResult, SqlWarning } from './result'
import type { ResultRow } from './rows'
import { commitEntry } from './unit-of-work'

/** Everything a statement returned: rows and columns for a query, a row count otherwise. */
export interface QueryResult<T extends ResultRow = ResultRow> {
  rows: T[]
  /** Result columns; empty for statements that return no rows. */
  columns: ColumnDescriptor[]
  /** Rows changed, for statements that return no rows; the number of rows for a query. */
  rowCount: number
  warnings: SqlWarning[]
}

/**
 * A statement that starts like a query. Only these take the one-round-trip
 * path (PRPSQLSTT + OPNQRY chained): anything else is prepared first, so
 * OPNQRY is never sent for a statement that is not a query.
 */
export function looksLikeQuery(sql: string): boolean {
  const text = sql.replace(/^(\s|--[^\n]*\n?|\/\*[\s\S]*?\*\/|\()*/, '')
  return /^(SELECT|WITH|VALUES)\b/i.test(text)
}

/**
 * Open a cursor on `sql`. Without parameters a query is prepared and opened
 * in one round trip; with parameters it is prepared and described first, so
 * the values are sent as the types the server expects. Statements that
 * return no rows are run and give an empty, closed cursor.
 */
export async function openCursor(
  session: Session,
  sql: string,
  values: readonly unknown[],
  options: QueryOptions,
): Promise<{ cursor: Cursor | undefined; result?: ExecuteResult; warnings: SqlWarning[] }> {
  if (values.length === 0 && looksLikeQuery(sql)) {
    return { cursor: await prepareAndOpen(session, sql, options), warnings: [] }
  }
  const stmt = await PreparedStatement.prepare(session, sql, options)
  try {
    if (!stmt.isQuery) {
      const result = await stmt.execute(values, options)
      await stmt.close()
      return { cursor: undefined, result, warnings: stmt.warnings }
    }
    // The statement (and its section) goes when the cursor closes.
    const cursor = await stmt.open(values, options, () => void stmt.close().catch(() => {}))
    return { cursor, warnings: stmt.warnings }
  } catch (err) {
    await stmt.close().catch(() => {})
    throw err
  }
}

/**
 * Open a cursor on a query, for reading rows a block at a time. A statement
 * that returns no rows is refused before it runs (it is prepared to find
 * out, and the section given back), so nothing is changed by mistake.
 */
export async function openQuery(
  session: Session,
  sql: string,
  values: readonly unknown[] = [],
  options: QueryOptions = {},
): Promise<Cursor> {
  if (!Array.isArray(values)) throw new TypeError('parameter values must be an array')
  checkQueryOptions(options)
  if (values.length === 0 && looksLikeQuery(sql)) return prepareAndOpen(session, sql, options)
  const stmt = await PreparedStatement.prepare(session, sql, options)
  try {
    if (!stmt.isQuery)
      throw new Db2Error('the statement returns no rows: use execute() or query() to run it')
    // The statement (and its section) goes when the cursor closes.
    const cursor = await stmt.open(values, options, () => void stmt.close().catch(() => {}))
    cursor.warnings.unshift(...stmt.warnings)
    return cursor
  } catch (err) {
    await stmt.close().catch(() => {})
    throw err
  }
}

/** Run `sql` and read every row. */
export async function query(
  session: Session,
  sql: string,
  values: readonly unknown[] = [],
  options: QueryOptions = {},
): Promise<QueryResult> {
  if (!Array.isArray(values)) throw new TypeError('parameter values must be an array')
  checkQueryOptions(options)
  const { cursor, result, warnings } = await openCursor(session, sql, values, options)
  if (!cursor)
    return {
      rows: [],
      columns: [],
      rowCount: result!.rowCount,
      warnings: [...warnings, ...result!.warnings],
    }
  const rows: ResultRow[] = []
  try {
    for (;;) {
      const block = await cursor.nextRows(options)
      if (block.length === 0) break
      for (const row of block) rows.push(row)
    }
  } finally {
    await cursor.close()
  }
  return {
    rows,
    columns: cursor.columns,
    rowCount: rows.length,
    warnings: [...warnings, ...cursor.warnings],
  }
}

/** Run a statement that returns no rows, with parameter values if any. */
export async function execute(
  session: Session,
  sql: string,
  values: readonly unknown[] = [],
  options: RequestOptions = {},
): Promise<ExecuteResult> {
  if (!Array.isArray(values)) throw new TypeError('parameter values must be an array')
  if (values.length === 0) return executeImmediate(session, sql, options)
  const stmt = await PreparedStatement.prepare(session, sql, options)
  try {
    const result = await stmt.execute(values, options)
    return { ...result, warnings: [...stmt.warnings, ...result.warnings] }
  } finally {
    await stmt.close().catch(() => {})
  }
}

/** PRPSQLSTT + SQLSTT + OPNQRY (+ RDBCMM) in one request chain. */
async function prepareAndOpen(
  session: Session,
  sql: string,
  options: QueryOptions,
): Promise<Cursor> {
  const section = session.sections.acquire()
  let owned = true
  const release = () => {
    if (owned) session.sections.release(section)
    owned = false
  }
  try {
    const target = sectionTarget(session, section)
    const prepare = buildPrpsqlstt(target, sqlText(session, sql))
    const entries: ChainEntry[] = [
      { type: DssType.REQUEST, payload: prepare.command },
      ...prepare.data.map((payload) => ({ type: DssType.OBJECT, payload, sameCorrelator: true })),
      { type: DssType.REQUEST, payload: buildOpnqry(target, blockOptions(options)) },
    ]
    const autocommit = session.autocommit
    if (autocommit) entries.push(commitEntry())
    const groups = replyGroups(await session.request(entries, options))
    // A failed prepare explains the failed open after it: report the prepare.
    const { columns, sqlca } = readDescription(session, groups[0]!, 'preparing SQL')
    const cursor = await openedCursor(session, groups, autocommit, () =>
      Cursor.fromOpenReplies(session, target, columns, groups[1]!, options, release),
    )
    cursor.warnings.unshift(...warningsOf(sqlca))
    return cursor
  } catch (err) {
    release()
    throw err
  }
}
