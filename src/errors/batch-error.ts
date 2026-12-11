import { Db2Error } from './db2-error'
import type { Db2SqlError } from './sql-error'

/** One parameter row of a batch that failed. */
export interface BatchRowError {
  /** Index of the row in the values given to executeBatch. */
  index: number
  error: Db2SqlError
}

/**
 * Some rows of a batch failed. The other rows of the same round trip still
 * ran (and were committed under autocommit); rows after that round trip were
 * not sent. `rowCounts` has the count of each row that ran, undefined for
 * failed rows and rows not run.
 */
export class Db2BatchError extends Db2Error {
  readonly rowCounts: (number | undefined)[]
  readonly errors: BatchRowError[]

  constructor(rowCounts: (number | undefined)[], errors: BatchRowError[]) {
    const first = errors[0]!
    const more = errors.length > 1 ? ` (and ${errors.length - 1} more rows)` : ''
    super(`batch row ${first.index} failed${more}: ${first.error.message}`, { cause: first.error })
    this.rowCounts = rowCounts
    this.errors = errors
  }
}
