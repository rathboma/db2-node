import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import { UowDisposition, buildExcsqlimm, expectSqlcard } from '../protocol/commands'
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
  const section = session.sections.immediate
  const { command, data } = buildExcsqlimm(
    {
      rdbnam: ctx.rdbnam,
      section,
      sql,
      singleByteText: !ctx.sqlMixed,
      allowCommit: session.transaction.sqlCommitAllowed,
    },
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
    // Warnings on the commit's own SQLCARD are not reported: the statement's are.
    try {
      checkEndUnitOfWork(session, groups[1]!, 'committing', UowDisposition.COMMITTED)
    } catch (err) {
      failure ??= err
    }
  }
  if (failure !== undefined) throw failure
  return executeResult(sqlca)
}
