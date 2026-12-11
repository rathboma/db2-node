import { CP } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import { expectSqlcard, replyFailure, sqlError } from '../protocol/commands'
import { parseSqldard } from '../protocol/sql'
import type { ColumnDescriptor, SqlCa } from '../protocol/sql'
import type { Session } from '../session'

export interface Description {
  columns: ColumnDescriptor[]
  /** The SQLCA that came with the description (warnings such as +347). */
  sqlca: SqlCa | undefined
}

/**
 * Read the reply to PRPSQLSTT or DSCSQLSTT: an SQLDARD describing columns
 * or parameters, or an SQLCARD when there is nothing to describe. Throws
 * what the server reported, e.g. Db2SqlError for a syntax error.
 */
export function readDescription(
  session: Session,
  replies: readonly DdmObject[],
  context: string,
): Description {
  const { reply } = session.sql
  const options = { ...reply, context }
  const failure = replyFailure(replies, options)
  if (failure) throw failure
  const sqldard = replies.find((o) => o.codePoint === CP.SQLDARD)
  if (!sqldard) return { columns: [], sqlca: expectSqlcard(replies, options) }
  const { sqlca, columns } = parseSqldard(sqldard.data, {
    littleEndian: reply.sqlcard.littleEndian,
    codec: reply.sqlcard.codec,
    mixedCodec: reply.sqlcard.mixedCodec,
    sqlam: session.sql.sqlam,
  })
  if (sqlca && sqlca.sqlcode < 0) throw sqlError(sqlca)
  return { columns, sqlca }
}
