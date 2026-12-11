import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import { buildExcsqlset, expectSqlcard, sqlError } from '../protocol/commands'
import { replyGroups } from '../session'
import type { ClientInfo, RequestOptions, Session } from '../session'

/** Special registers the driver sets with EXCSQLSET. Unset fields are left as they are. */
export interface SpecialRegisters {
  /** CURRENT SCHEMA, exactly as stored (case-sensitive). */
  schema?: string
  /** CURRENT PATH: schema names, in order. */
  path?: readonly string[]
  /** CLIENT USERID, WRKSTNNAME and APPLNAME. An empty string clears one. */
  clientInfo?: ClientInfo
}

/**
 * SQLCODE +799: Db2 ignored a SET statement in EXCSQLSET (bad syntax, or a
 * register it does not have) instead of failing it. The driver writes these
 * statements itself, so it is reported as an error.
 */
const SET_IGNORED = 799

/** An SQL string constant. */
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`

const CLIENT_REGISTERS: ReadonlyArray<[keyof ClientInfo, string]> = [
  ['user', 'USERID'],
  ['workstation', 'WRKSTNNAME'],
  ['application', 'APPLNAME'],
]

type Kind = 'schema' | 'path' | keyof ClientInfo

/** The SET statements for `registers`, in the order they are sent. */
export function specialRegisterStatements(registers: SpecialRegisters): string[] {
  return planStatements(registers).map(([, sql]) => sql)
}

/** Remember a register the server accepted, for session.registers. */
function record(session: Session, kind: Kind, registers: SpecialRegisters) {
  const r = session.registers
  if (kind === 'schema') r.schema = registers.schema
  else if (kind === 'path') r.path = [...registers.path!]
  else r.clientInfo = { ...r.clientInfo, [kind]: registers.clientInfo![kind] }
}

function planStatements(registers: SpecialRegisters): Array<[Kind, string]> {
  const out: Array<[Kind, string]> = []
  const { schema, path, clientInfo } = registers
  if (schema !== undefined) {
    if (typeof schema !== 'string' || schema === '')
      throw new TypeError('schema must be a non-empty string')
    out.push(['schema', `SET SCHEMA ${literal(schema)}`])
  }
  if (path !== undefined) {
    if (!Array.isArray(path) || path.length === 0 || path.some((p) => typeof p !== 'string' || !p))
      throw new TypeError('path must be a non-empty array of schema names')
    out.push(['path', `SET PATH = ${path.map(literal).join(', ')}`])
  }
  for (const [field, register] of CLIENT_REGISTERS) {
    const value = clientInfo?.[field]
    if (value === undefined) continue
    if (typeof value !== 'string') throw new TypeError(`clientInfo.${field} must be a string`)
    out.push([field, `SET CLIENT ${register} ${literal(value)}`])
  }
  return out
}

/**
 * Set special registers with EXCSQLSET: one command per statement, all in
 * one round trip, so a failure names the statement that failed. Throws
 * Db2SqlError if the server refuses or ignores one; the ones before it
 * stay set.
 */
export async function setSpecialRegisters(
  session: Session,
  registers: SpecialRegisters,
  options: RequestOptions = {},
): Promise<void> {
  const plan = planStatements(registers)
  if (plan.length === 0) return
  const statements = plan.map(([, sql]) => sql)
  const kinds = plan.map(([kind]) => kind)
  const ctx = session.sql
  const entries: ChainEntry[] = []
  for (const sql of statements) {
    const { command, data } = buildExcsqlset(
      {
        rdbnam: ctx.rdbnam,
        section: session.sections.immediate,
        statements: [sql],
        singleByteText: !ctx.sqlMixed,
      },
      ctx.ddmCodec,
      ctx.sqlCodec,
    )
    entries.push({ type: DssType.REQUEST, payload: command })
    for (const payload of data)
      entries.push({ type: DssType.OBJECT, payload, sameCorrelator: true })
  }
  const groups = replyGroups(await session.request(entries, options))
  statements.forEach((sql, i) => {
    const context = `setting special registers (${sql.split(' ', 3).join(' ')})`
    const sqlca = expectSqlcard(groups[i]!, { ...ctx.reply, context })
    if (sqlca?.sqlcode === SET_IGNORED) throw sqlError(sqlca)
    record(session, kinds[i]!, registers)
  })
}
