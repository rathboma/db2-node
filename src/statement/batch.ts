import { Db2BatchError, Db2SqlError } from '../errors'
import type { BatchRowError } from '../errors'
import type { DdmObject } from '../protocol/ddm'
import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import { UowDisposition, buildExcsqlstt, expectSqlcard, replyFailure } from '../protocol/commands'
import type { SectionTarget } from '../protocol/commands'
import type { ColumnDescriptor } from '../protocol/sql'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'
import { parameterData } from './parameters'
import { executeResult } from './result'
import type { SqlWarning } from './result'
import { checkEndUnitOfWork, commitEntry } from './unit-of-work'

export interface BatchOptions extends RequestOptions {
  /** Most rows sent in one round trip. Default 1000. */
  rowsPerRequest?: number
  /** @internal Run before each round trip (to prepare the statement again). */
  before?: () => Promise<void>
}

export interface BatchResult {
  /** Rows changed by each parameter row, in order. */
  rowCounts: number[]
  /** Sum of rowCounts. */
  rowCount: number
  warnings: SqlWarning[]
}

const DEFAULT_ROWS_PER_REQUEST = 1000
/** Parameter bytes per round trip before a chain is cut short of rowsPerRequest. */
const MAX_REQUEST_BYTES = 4 * 1024 * 1024

/**
 * Run a prepared statement once per parameter row: EXCSQLSTT and its SQLDTA
 * for each row, many rows chained in one round trip, each row with its own
 * reply. Under autocommit each round trip is committed. If rows fail, the
 * rest of that round trip still runs, then Db2BatchError is thrown.
 */
export async function runBatch(
  session: Session,
  target: SectionTarget,
  parameters: readonly ColumnDescriptor[],
  rows: readonly (readonly unknown[])[],
  options: BatchOptions = {},
): Promise<BatchResult> {
  if (!Array.isArray(rows)) throw new TypeError('batch rows must be an array of value arrays')
  const perRequest = options.rowsPerRequest ?? DEFAULT_ROWS_PER_REQUEST
  if (!Number.isInteger(perRequest) || perRequest < 1) {
    throw new RangeError('rowsPerRequest must be a positive integer')
  }
  const rowCounts: (number | undefined)[] = new Array<number | undefined>(rows.length)
  const warnings: SqlWarning[] = []
  let next = 0
  while (next < rows.length) {
    await options.before?.()
    const { entries, count } = chainRows(session, target, parameters, rows, next, perRequest)
    const autocommit = session.autocommit
    if (autocommit) entries.push(commitEntry())
    // The server runs the rest of the chain after a failed row.
    entries.at(-1)!.continueOnError = false
    const groups = replyGroups(await session.request(entries, options))
    let errors: BatchRowError[]
    try {
      errors = readRows(session, groups.slice(0, count), next, rowCounts, warnings)
    } finally {
      if (autocommit) {
        checkEndUnitOfWork(session, groups[count]!, 'committing', UowDisposition.COMMITTED)
      }
    }
    if (errors.length > 0) {
      forgetRolledBack(errors, rowCounts, autocommit ? next : 0)
      throw new Db2BatchError(rowCounts, errors)
    }
    next += count
  }
  const counts = rowCounts as number[]
  return { rowCounts: counts, rowCount: counts.reduce((a, b) => a + b, 0), warnings }
}

/** EXCSQLSTT + SQLDTA for rows from `start`, up to the row and byte limits. */
function chainRows(
  session: Session,
  target: SectionTarget,
  parameters: readonly ColumnDescriptor[],
  rows: readonly (readonly unknown[])[],
  start: number,
  perRequest: number,
): { entries: ChainEntry[]; count: number } {
  const command = buildExcsqlstt(target, { allowCommit: session.transaction.sqlCommitAllowed })
  const entries: ChainEntry[] = []
  let bytes = 0
  let count = 0
  while (start + count < rows.length && count < perRequest) {
    if (count > 0 && bytes >= MAX_REQUEST_BYTES) break
    const data = parameterData(session, parameters, rows[start + count]!)
    const row: ChainEntry[] = [{ type: DssType.REQUEST, payload: command }, ...data]
    row.at(-1)!.continueOnError = true
    entries.push(...row)
    // A streamed LOB's size is unknown: end the round trip with its row.
    bytes += data.some((e) => e.stream)
      ? MAX_REQUEST_BYTES
      : command.length + data.reduce((n, e) => n + e.payload.length, 0)
    count++
  }
  return { entries, count }
}

/** Each row's count or SQL error. Any other failure is thrown at once. */
function readRows(
  session: Session,
  groups: readonly (readonly DdmObject[])[],
  first: number,
  rowCounts: (number | undefined)[],
  warnings: SqlWarning[],
): BatchRowError[] {
  const options = { ...session.sql.reply, context: 'executing a batch' }
  const errors: BatchRowError[] = []
  groups.forEach((replies, i) => {
    // No reply: the server did not run the row (rowCounts stays undefined).
    if (replies.length === 0) return
    try {
      const failure = replyFailure(replies, options)
      if (failure) throw failure
      const result = executeResult(expectSqlcard(replies, options))
      rowCounts[first + i] = result.rowCount
      warnings.push(...result.warnings)
    } catch (err) {
      if (!(err instanceof Db2SqlError)) throw err
      errors.push({ index: first + i, error: err })
    }
  })
  return errors
}

/**
 * A row that rolled back the unit of work (class 40, e.g. -911) took the
 * rows before it with it, back to `uowStart`: they no longer count.
 */
function forgetRolledBack(
  errors: readonly BatchRowError[],
  rowCounts: (number | undefined)[],
  uowStart: number,
) {
  const last = errors.findLast((e) => e.error.sqlstate.startsWith('40'))
  if (!last) return
  rowCounts.fill(undefined, uowStart, last.index)
}
