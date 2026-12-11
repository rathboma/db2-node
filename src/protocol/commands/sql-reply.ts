import { CP } from '../ddm'
import type { DdmObject } from '../ddm'
import { parseSqlcard } from '../sql'
import type { SqlCa } from '../sql'
import { expectReply } from './expect-reply'
import type { ExpectReplyOptions } from './expect-reply'
import { sqlError } from './reply-errors'

/**
 * The SQLCA from one SQL command's replies. Throws what the server reported:
 * a failing reply message, or Db2SqlError for a negative SQLCODE. Returns
 * undefined when the SQLCA is null (success with nothing to report).
 */
export function expectSqlcard(
  replies: readonly DdmObject[],
  options: ExpectReplyOptions,
): SqlCa | undefined {
  const card = expectReply(replies, CP.SQLCARD, options)
  const sqlca = parseSqlcard(card.data, options.sqlcard)
  if (sqlca && sqlca.sqlcode < 0) throw sqlError(sqlca)
  return sqlca
}

/** True when the replies include RDBUPDRM: the statement changed the database. */
export function updatedDatabase(replies: readonly DdmObject[]): boolean {
  return replies.some((o) => o.codePoint === CP.RDBUPDRM)
}
