import { Db2Error, Db2ProtocolError } from '../errors'
import { CP } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import { DssType } from '../protocol/dss'
import type { ChainEntry } from '../protocol/dss'
import {
  UowDisposition,
  buildClsqry,
  buildExcsqlstt,
  parseOpnqryrm,
  parseRslsetrm,
  parseSqldtard,
  replyFailure,
  sqlError,
} from '../protocol/commands'
import type { PackageSection, SectionTarget } from '../protocol/commands'
import { parseRowDescriptor } from '../protocol/fdoca'
import { RowDecoder, parseSqlcard, parseSqldard } from '../protocol/sql'
import type { ColumnDescriptor, SqlCa } from '../protocol/sql'
import { replyGroups } from '../session'
import type { Session } from '../session'
import { Cursor } from './cursor'
import { blockOptions } from './options'
import type { QueryOptions } from './options'
import { isOutput, parameterData } from './parameters'
import { executeResult } from './result'
import type { ExecuteResult, SqlWarning } from './result'
import type { ResultRow } from './rows'
import { checkEndUnitOfWork, commit, commitEntry } from './unit-of-work'

export interface CallOptions extends QueryOptions {
  /** Read the procedure's result sets (default true). False asks the server for none. */
  resultSets?: boolean
}

/** One result set of a procedure, read in full. */
export interface ResultSet {
  rows: ResultRow[]
  columns: ColumnDescriptor[]
  warnings: SqlWarning[]
}

/** The outcome of a CALL. */
export interface CallResult extends ExecuteResult {
  /** OUT and INOUT parameter values, keyed by parameter name (or 1-based position). */
  outParameters: Record<string, unknown>
  /** Result sets the procedure returned, in order. */
  resultSets: ResultSet[]
}

/** A statement that starts with CALL. */
export function looksLikeCall(sql: string): boolean {
  const text = sql.replace(/^(\s|--[^\n]*\n?|\/\*[\s\S]*?\*\/)*/, '')
  return /^CALL\b/i.test(text)
}

/**
 * Run a prepared CALL (EXCSQLSTT, with OUTEXP when it has OUT parameters and
 * MAXRSLCNT to get its result sets). Result-set cursors are not held over a
 * commit, so under autocommit the commit is sent once they are all read.
 */
export async function runCall(
  session: Session,
  target: SectionTarget,
  parameters: readonly ColumnDescriptor[],
  values: readonly unknown[],
  options: CallOptions = {},
): Promise<CallResult> {
  const wantSets = options.resultSets !== false
  const command = buildExcsqlstt(target, {
    allowCommit: session.transaction.sqlCommitAllowed,
    outputExpected: parameters.some(isOutput),
    resultSets: wantSets ? blockOptions(options) : undefined,
  })
  const entries: ChainEntry[] = [
    { type: DssType.REQUEST, payload: command },
    ...parameterData(session, parameters, values),
  ]
  const autocommit = session.autocommit
  // Without result sets the commit can go in the same round trip.
  if (autocommit && !wantSets) entries.push(commitEntry())
  const groups = replyGroups(await session.request(entries, options))
  let result: CallResult | undefined
  let failure: unknown
  try {
    result = await readCall(session, target, parameters, groups[0]!, options)
  } catch (err) {
    failure = err
  }
  if (autocommit) {
    try {
      if (wantSets) await commit(session)
      else checkEndUnitOfWork(session, groups.at(-1)!, 'committing', UowDisposition.COMMITTED)
    } catch (err) {
      failure ??= err
    }
  }
  if (failure !== undefined) throw failure
  return result!
}

async function readCall(
  session: Session,
  target: SectionTarget,
  parameters: readonly ColumnDescriptor[],
  replies: readonly DdmObject[],
  options: CallOptions,
): Promise<CallResult> {
  const [head, ...sets] = splitResultSets(replies)
  const reply = { ...session.sql.reply, context: 'calling the procedure' }
  const failure = replyFailure(head!, reply)
  if (failure) throw failure
  const rslset = head!.find((o) => o.codePoint === CP.RSLSETRM)
  const sections = rslset ? parseRslsetrm(rslset, session.sql.ddmCodec) : []
  let status: CallResult
  try {
    if (sections.length !== sets.length) {
      throw new Db2ProtocolError(
        `the CALL named ${sections.length} result sets but ${sets.length} were opened`,
      )
    }
    const { sqlca, outValues } = readStatus(session, head!, options)
    if (sqlca && sqlca.sqlcode < 0) throw sqlError(sqlca)
    status = {
      ...executeResult(sqlca),
      outParameters: outParameters(parameters, outValues),
      resultSets: [],
    }
  } catch (err) {
    await closeResultSets(session, target, sections, sets)
    throw err
  }
  return { ...status, resultSets: await readResultSets(session, target, sections, sets, options) }
}

/** The CALL's own replies, then the replies of each result set (each from its OPNQRYRM). */
function splitResultSets(replies: readonly DdmObject[]): DdmObject[][] {
  const parts: DdmObject[][] = [[]]
  for (const o of replies) {
    if (o.codePoint === CP.OPNQRYRM) parts.push([])
    parts.at(-1)!.push(o)
  }
  return parts
}

/** The CALL's SQLCA, from an SQLCARD or from the SQLDTARD row that holds the OUT values. */
function readStatus(
  session: Session,
  head: readonly DdmObject[],
  options: CallOptions,
): { sqlca: SqlCa | undefined; outValues: unknown[] | undefined } {
  const dtard = head.findIndex((o) => o.codePoint === CP.SQLDTARD)
  if (dtard < 0) {
    const card = head.find((o) => o.codePoint === CP.SQLCARD)
    if (!card) throw new Db2ProtocolError('the CALL reply has no SQLCARD or SQLDTARD')
    return { sqlca: parseSqlcard(card.data, session.sql.reply.sqlcard), outValues: undefined }
  }
  const { descriptor, data } = parseSqldtard(head[dtard]!)
  // The server's representation: byte order, float format and CCSIDs.
  const decoder = new RowDecoder(parseRowDescriptor(descriptor), {
    ...session.sql.rows,
    types: options.types,
  })
  const sqlcas = decoder.pushQrydta(data)
  // LOB output values follow as EXTDTA.
  for (const o of head.slice(dtard + 1)) {
    if (o.codePoint === CP.EXTDTA) decoder.pushExtdta(o.data)
  }
  decoder.finish()
  return { sqlca: sqlcas[0]?.sqlca, outValues: decoder.takeRows()[0] }
}

/**
 * Name the output values. The SQLDTARD row holds the OUT and INOUT
 * parameters in order (or every parameter, which is accepted too).
 */
function outParameters(
  parameters: readonly ColumnDescriptor[],
  values: unknown[] | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!values) return out
  const outputs = parameters.flatMap((p, i) => (isOutput(p) ? [i] : []))
  const all = values.length === parameters.length && values.length !== outputs.length
  if (!all && values.length !== outputs.length) {
    throw new Db2ProtocolError(
      `the CALL returned ${values.length} output values for ${outputs.length} OUT parameters`,
    )
  }
  outputs.forEach((index, n) => {
    const p = parameters[index]!
    const key = p.name && !p.unnamed ? p.name : String(index + 1)
    out[key] = values[all ? index : n]
  })
  return out
}

async function readResultSets(
  session: Session,
  target: SectionTarget,
  sections: readonly PackageSection[],
  sets: readonly DdmObject[][],
  options: CallOptions,
): Promise<ResultSet[]> {
  const cursors: Cursor[] = []
  try {
    for (let i = 0; i < sets.length; i++) {
      const at = { ...target, section: sections[i]! }
      let columns: ColumnDescriptor[]
      try {
        columns = resultSetColumns(session, sets[i]!)
      } catch (err) {
        await closeResultSets(session, target, sections.slice(i), sets.slice(i))
        throw err
      }
      // The caller commits once every result set is read. A cursor that
      // fails to open closes itself.
      const open = Cursor.fromOpenReplies(session, at, columns, sets[i]!, options, () => {}, false)
      cursors.push(
        await open.catch(async (err: unknown) => {
          await closeResultSets(session, target, sections.slice(i + 1), sets.slice(i + 1))
          throw err
        }),
      )
    }
    const out: ResultSet[] = []
    for (const cursor of cursors) out.push(await readAll(cursor, options))
    return out
  } finally {
    for (const cursor of cursors) await cursor.close().catch(() => {})
  }
}

/**
 * Close result sets the server opened that no Cursor took over (CLSQRY for
 * each, in one round trip), so a failed CALL leaves no cursor open.
 * Failures are ignored: the CALL's own error is the one to report.
 */
async function closeResultSets(
  session: Session,
  target: SectionTarget,
  sections: readonly PackageSection[],
  sets: readonly DdmObject[][],
): Promise<void> {
  const entries: ChainEntry[] = []
  sets.forEach((set, i) => {
    const section = sections[i]
    if (!section) return
    const { instance } = parseOpnqryrm(set[0]!)
    const payload = buildClsqry({ ...target, section }, instance)
    entries.push({ type: DssType.REQUEST, payload })
  })
  if (entries.length === 0 || session.state === 'failed' || session.state === 'closed') return
  await session.request(entries).catch(() => {})
}

/** SQLCINRD: the columns of a result set, laid out as SQLDARD without its SQLCA. */
function resultSetColumns(session: Session, replies: readonly DdmObject[]): ColumnDescriptor[] {
  const cinrd = replies.find((o) => o.codePoint === CP.SQLCINRD)
  if (!cinrd) throw new Db2Error('the server sent a result set without its columns (SQLCINRD)')
  const { sqlcard } = session.sql.reply
  const nullSqlca = Buffer.from([0xff])
  return parseSqldard(Buffer.concat([nullSqlca, cinrd.data]), {
    littleEndian: sqlcard.littleEndian,
    codec: sqlcard.codec,
    mixedCodec: sqlcard.mixedCodec,
    sqlam: session.sql.sqlam,
  }).columns
}

async function readAll(cursor: Cursor, options: CallOptions): Promise<ResultSet> {
  const rows: ResultRow[] = []
  for (;;) {
    const block = await cursor.nextRows(options)
    if (block.length === 0) break
    for (const row of block) rows.push(row)
  }
  return { rows, columns: cursor.columns, warnings: cursor.warnings }
}
