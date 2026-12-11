import { Db2SqlError } from '../errors'
import type { Session } from '../session'
import { query } from './query'

/** Characters to separate tokens with, in order of preference: one not in any token. */
const DELIMITERS = [';', '|', '~', '^', '#', '\u0001']

/** SQLERRM's limit on the token string. */
const MAX_TOKENS_LENGTH = 70

const literal = (s: string) => `'${s.replace(/'/g, "''")}'`

/**
 * The query that asks the server for an error's message text:
 * SYSPROC.SQLERRM, which formats the message the way the Db2 CLP shows it.
 * Undefined when the tokens cannot be passed to it.
 */
export function serverMessageSql(err: Db2SqlError): string | undefined {
  const tokens = err.tokens
  const delimiter = DELIMITERS.find((d) => tokens.every((t) => !t.includes(d)))
  if (delimiter === undefined) return undefined
  const joined = tokens.join(delimiter)
  if (joined.length > MAX_TOKENS_LENGTH) return undefined
  const msgid = `SQL${Math.abs(err.sqlcode)}`
  return (
    `VALUES SYSPROC.SQLERRM(${literal(msgid)}, ${literal(joined)}, ` +
    `${literal(delimiter)}, 'en_US', 1)`
  )
}

/**
 * Put the server's message text on a Db2SqlError when the connection asked
 * for it (ConnectOptions.serverMessages). Costs one round trip; if the
 * lookup fails the built message stays.
 */
export async function addServerMessage(session: Session, err: unknown): Promise<void> {
  if (!(err instanceof Db2SqlError) || !session.serverMessages) return
  // SYSPROC.SQLERRM is Db2 LUW's; elsewhere the lookup would only fail.
  if (session.server.product !== 'LUW') return
  if (err.serverMessage !== undefined || session.state === 'failed' || session.state === 'closed')
    return
  const sql = serverMessageSql(err)
  if (!sql) return
  try {
    const { rows } = await query(session, sql, [], { rowMode: 'array' })
    const text = (rows[0] as unknown[] | undefined)?.[0]
    if (typeof text !== 'string' || text.trim() === '') return
    err.serverMessage = text.trim()
    err.message = err.serverMessage
  } catch {
    // Keep the message built from the SQLCODE and tokens.
  }
}

/** Run `work`; a Db2SqlError it throws gets the server's message text first. */
export async function withServerMessage<T>(session: Session, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    await addServerMessage(session, err)
    throw err
  }
}
