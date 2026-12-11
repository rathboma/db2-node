import type { Codec } from '../../encoding'
import { Db2ProtocolError } from '../../errors'
import type { Db2Error } from '../../errors'
import { CP } from '../ddm'
import type { DdmObject } from '../ddm'
import { parseSqlcard } from '../sql'
import type { SqlcardOptions } from '../sql'
import { replyError } from './reply-errors'
import { Severity, parseReplyMessage, replyName } from './reply-message'

/**
 * The error the server reported in one request's replies: the first reply
 * message with severity ERROR or worse, with the first SQLCARD after it.
 * Undefined when nothing failed.
 */
export function replyFailure(
  replies: readonly DdmObject[],
  options: ExpectReplyOptions,
): Db2Error | undefined {
  const at = replies.findIndex(
    (o) =>
      isReplyMessage(o.codePoint) &&
      (parseReplyMessage(o, options.codec).svrcod ?? 0) >= Severity.ERROR,
  )
  if (at < 0) return undefined
  const card = replies.slice(at).find((o) => o.codePoint === CP.SQLCARD)
  const sqlca = card ? parseSqlcard(card.data, options.sqlcard) : undefined
  return replyError(parseReplyMessage(replies[at]!, options.codec), options.context, sqlca)
}

/** Every DDM code point the server uses for a reply message (`*RM`). */
function isReplyMessage(cp: number): boolean {
  return (cp >= 0x1200 && cp <= 0x12ff) || (cp >= 0x2200 && cp <= 0x22ff)
}

export interface ExpectReplyOptions {
  /** What was being done, for error messages, e.g. `accessing database TESTDB`. */
  context: string
  /** Codec for DDM character parameters. */
  codec: Codec
  /** How to read an SQLCARD that explains a failure. */
  sqlcard: SqlcardOptions
}

/**
 * The reply object `codePoint` from one request's replies. If it is missing
 * or is itself an error, throw the error the server reported: the first reply
 * message with severity ERROR or worse, with the SQLCARD that followed it.
 */
export function expectReply(
  replies: readonly DdmObject[],
  codePoint: number,
  options: ExpectReplyOptions,
): DdmObject {
  const failure = replyFailure(replies, options)
  if (failure) throw failure
  const found = replies.find((o) => o.codePoint === codePoint)
  if (found) return found
  const got = replies.map((o) => replyName(o.codePoint)).join(', ') || 'nothing'
  throw new Db2ProtocolError(`${options.context}: expected ${replyName(codePoint)}, got ${got}`)
}
