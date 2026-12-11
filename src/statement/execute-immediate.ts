import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import { buildExcsqlimm, expectSqlcard } from '../protocol/commands'
import type { SqlCa } from '../protocol/sql'
import { replyGroups } from '../session'
import type { RequestOptions, Session } from '../session'
import { executeResult } from './result'
import type { ExecuteResult } from './result'
import { checkEndUnitOfWork, commitEntry } from './unit-of-work'

/**
 * Run an SQL statement without parameters or a result set (DDL, DML, SET,
 * ...) with EXCSQLIMM, in one round trip. With autocommit on, RDBCMM goes
 * in the same request chain. Throws Db2SqlError if the statement fails.
 */
export async function executeImmediate(
  session: Session,
  sql: string,
  options: RequestOptions = {},
): Promise<ExecuteResult> {
  const ctx = session.sql
  const section = session.sections.acquire()
  try {
    const { command, data } = buildExcsqlimm(
      { rdbnam: ctx.rdbnam, section, sql },
      ctx.ddmCodec,
      ctx.sqlCodec,
    )
    const entries: ChainEntry[] = [
      { type: DssType.REQUEST, payload: command },
      ...data.map((payload) => ({ type: DssType.OBJECT, payload, sameCorrelator: true })),
    ]
    const autocommit = session.autocommit
    if (autocommit) entries.push(commitEntry())
    const groups = replyGroups(await session.request(entries, options))
    // The statement's own error wins over one from the commit after it.
    let sqlca: SqlCa | undefined
    let failure: unknown
    try {
      sqlca = expectSqlcard(groups[0]!, { ...ctx.reply, context: 'executing SQL' })
    } catch (err) {
      failure = err
    }
    if (autocommit) {
      try {
        checkEndUnitOfWork(session, groups[1]!, 'committing')
      } catch (err) {
        failure ??= err
      }
    }
    if (failure !== undefined) throw failure
    return executeResult(sqlca)
  } finally {
    session.sections.release(section)
  }
}
