import { Db2Error } from '../errors'
import { CP } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import {
  UowDisposition,
  buildDscsqlstt,
  buildExcsqlstt,
  buildOpnqry,
  buildPrpsqlstt,
  expectSqlcard,
} from '../protocol/commands'
import type { PackageSection, SectionTarget } from '../protocol/commands'
import { encodeSqldta } from '../protocol/sql'
import type { ColumnDescriptor, SqlCa } from '../protocol/sql'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'
import { Cursor } from './cursor'
import { readDescription } from './describe'
import { blockOptions, checkQueryOptions } from './options'
import type { ArrayRowOptions, ObjectRowOptions, QueryOptions } from './options'
import type { ObjectRow } from './rows'
import { executeResult, warningsOf } from './result'
import type { ExecuteResult, SqlWarning } from './result'
import { checkEndUnitOfWork, commitEntry } from './unit-of-work'

const request = (payload: Buffer): ChainEntry => ({ type: DssType.REQUEST, payload })
const data = (payload: Buffer): ChainEntry => ({
  type: DssType.OBJECT,
  payload,
  sameCorrelator: true,
})

/**
 * A statement prepared in its own package section (PRPSQLSTT), with its
 * result columns and parameters described. It can be run many times with
 * different parameter values; `close()` gives the section back. One cursor
 * at a time: close the last one before opening another.
 */
export class PreparedStatement {
  private cursor: Cursor | undefined
  private closed = false
  /** Warnings from preparing (e.g. +347 for a recursive query). */
  readonly warnings: SqlWarning[]

  private constructor(
    private readonly session: Session,
    private readonly section: PackageSection,
    readonly sql: string,
    /** Result columns; empty for statements that return no rows. */
    readonly columns: ColumnDescriptor[],
    /** Parameter markers, in order. */
    readonly parameters: ColumnDescriptor[],
    prepareSqlca: SqlCa | undefined,
  ) {
    this.warnings = warningsOf(prepareSqlca)
    session.openStatements.add(this)
  }

  /**
   * Prepare `sql` and describe its columns and parameters in one round trip
   * (PRPSQLSTT + SQLSTT + DSCSQLSTT).
   */
  static async prepare(
    session: Session,
    sql: string,
    options: RequestOptions = {},
  ): Promise<PreparedStatement> {
    const section = session.sections.acquire()
    try {
      const target = sectionTarget(session, section)
      const { command, data: text } = buildPrpsqlstt(target, sqlText(session, sql))
      const [prepared, described] = replyGroups(
        await session.request(
          [request(command), ...text.map(data), request(buildDscsqlstt(target))],
          options,
        ),
      )
      const result = readDescription(session, prepared!, 'preparing SQL')
      const params = readDescription(session, described!, 'describing parameters')
      return new PreparedStatement(
        session,
        section,
        sql,
        result.columns,
        params.columns,
        result.sqlca,
      )
    } catch (err) {
      session.sections.release(section)
      throw err
    }
  }

  /** True when the statement returns rows (a query). */
  get isQuery(): boolean {
    return this.columns.length > 0
  }

  /**
   * Run a statement that returns no rows (EXCSQLSTT with the values as
   * SQLDTA), committing it when autocommit is on.
   */
  async execute(
    values: readonly unknown[] = [],
    options: RequestOptions = {},
  ): Promise<ExecuteResult> {
    this.checkOpen()
    if (this.isQuery) throw new Db2Error('the statement returns rows: use open() or query()')
    const target = sectionTarget(this.session, this.section)
    const entries: ChainEntry[] = [
      request(buildExcsqlstt(target, { allowCommit: this.session.transaction.sqlCommitAllowed })),
      ...this.parameterData(values),
    ]
    const autocommit = this.session.autocommit
    if (autocommit) entries.push(commitEntry())
    const groups = replyGroups(await this.session.request(entries, options))
    return withCommit(this.session, groups, autocommit, () => {
      const replies = groups[0]!
      const options = { ...this.session.sql.reply, context: 'executing SQL' }
      const result = executeResult(expectSqlcard(replies, options))
      // Result sets of a CALL come with procedures (#60); until then refuse
      // them rather than leave their cursors open.
      if (replies.some((o) => o.codePoint === CP.RSLSETRM || o.codePoint === CP.OPNQRYRM)) {
        throw new Db2Error('the statement returned result sets, which are not supported yet')
      }
      return result
    })
  }

  /**
   * Open a cursor on the query (OPNQRY with the values as SQLDTA). With
   * autocommit on, the open is committed in the same round trip; the
   * cursor stays open, as the NULLID packages hold cursors over commits.
   * Rows are objects, or arrays with `rowMode: 'array'`; `R` types them.
   */
  open<R extends object = ObjectRow>(
    values?: readonly unknown[],
    options?: ObjectRowOptions,
  ): Promise<Cursor<R>>
  open<R extends unknown[] = unknown[]>(
    values: readonly unknown[],
    options: ArrayRowOptions,
  ): Promise<Cursor<R>>
  open(values?: readonly unknown[], options?: QueryOptions): Promise<Cursor>
  open(values: readonly unknown[] = [], options: QueryOptions = {}): Promise<Cursor> {
    return this.openCursor(values, options, () => {})
  }

  /** @internal open(), with `afterClose` run once the cursor is closed. */
  async openCursor(
    values: readonly unknown[],
    options: QueryOptions,
    afterClose: () => void,
  ): Promise<Cursor> {
    this.checkOpen()
    checkQueryOptions(options)
    if (this.cursor && !this.cursor.done) {
      throw new Db2Error('close the open cursor of this statement before opening another')
    }
    // A cursor whose rows were all read may still be open on the server.
    await this.cursor?.close()
    const target = sectionTarget(this.session, this.section)
    const entries = [
      request(buildOpnqry(target, blockOptions(options))),
      ...this.parameterData(values),
    ]
    const autocommit = this.session.autocommit
    if (autocommit) entries.push(commitEntry())
    const groups = replyGroups(await this.session.request(entries, options))
    const cursor = await openedCursor(this.session, groups, autocommit, () =>
      Cursor.fromOpenReplies(this.session, target, this.columns, groups[0]!, options, afterClose),
    )
    this.cursor = cursor
    return cursor
  }

  /** Close any open cursor and give the section back. Safe to call twice. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    try {
      await this.cursor?.close()
    } finally {
      this.session.sections.release(this.section)
      this.session.openStatements.delete(this)
    }
  }

  private parameterData(values: readonly unknown[]): ChainEntry[] {
    if (!Array.isArray(values)) throw new TypeError('parameter values must be an array')
    if (values.length !== this.parameters.length) {
      throw new RangeError(
        `the statement has ${this.parameters.length} parameters, ${values.length} values given`,
      )
    }
    if (values.length === 0) return []
    // The driver's own byte order (ACCRDB TYPDEFNAM), not the server's.
    const { sqldta, extdta } = encodeSqldta(values, this.parameters, this.session.sql.parameters)
    return [data(sqldta), ...extdta.map(data)]
  }

  private checkOpen() {
    if (this.closed) throw new Db2Error('the prepared statement is closed')
  }
}

export function sectionTarget(session: Session, section: PackageSection): SectionTarget {
  const { rdbnam, ddmCodec } = session.sql
  return { rdbnam, section, ddmCodec }
}

export function sqlText(session: Session, sql: string) {
  if (typeof sql !== 'string') throw new TypeError('sql must be a string')
  return { sql, codec: session.sql.sqlCodec, mixed: session.sql.sqlMixed }
}

/**
 * The cursor from OPNQRY's replies, then the commit chained after it. If the
 * commit failed, the cursor is closed and the commit's error thrown.
 */
export async function openedCursor(
  session: Session,
  groups: readonly (readonly DdmObject[])[],
  autocommit: boolean,
  open: () => Promise<Cursor>,
): Promise<Cursor> {
  const cursor = await open()
  if (autocommit) {
    try {
      checkEndUnitOfWork(session, groups.at(-1)!, 'committing', UowDisposition.COMMITTED)
    } catch (err) {
      await cursor.close().catch(() => {})
      throw err
    }
  }
  return cursor
}

/**
 * Run `read` on a statement's replies, then check the commit chained after
 * it. The statement's own error wins over one from the commit.
 */
export function withCommit<T>(
  session: Session,
  groups: readonly (readonly DdmObject[])[],
  autocommit: boolean,
  read: () => T,
): T {
  let result: T | undefined
  let failure: unknown
  try {
    result = read()
  } catch (err) {
    failure = err
  }
  if (autocommit) {
    try {
      checkEndUnitOfWork(session, groups.at(-1)!, 'committing', UowDisposition.COMMITTED)
    } catch (err) {
      failure ??= err
    }
  }
  if (failure !== undefined) throw failure
  return result as T
}
