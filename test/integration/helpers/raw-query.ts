import { connect } from '../../../src'
import type { Connection } from '../../../src'
import { getDb2Server } from '../harness/server'
import { sessionOf } from '../../../src/client/connection'
import { Db2Error } from '../../../src/errors'
import { getCodec } from '../../../src/encoding'
import { writePkgnamcsn, sqlError } from '../../../src/protocol/commands'
import { CP, DdmWriter, parameterMap, readU64 } from '../../../src/protocol/ddm'
import type { DdmObject } from '../../../src/protocol/ddm'
import { DssType } from '../../../src/protocol/dss'
import type { ChainEntry } from '../../../src/protocol/dss'
import { RowDecoder, parseRowDescriptor } from '../../../src/protocol/fdoca'
import type { Row } from '../../../src/protocol/fdoca'
import { encodeSqldta, encodeSqlstt, parseSqlcard, parseSqldard } from '../../../src/protocol/sql'
import type { ColumnDescriptor, SqlCa } from '../../../src/protocol/sql'
import { replyGroups } from '../../../src/session'
import type { TypeOptions } from '../../../src/types'

/**
 * A minimal prepare/open/fetch client for integration tests of the data
 * type codecs, built straight on the session: PRPSQLSTT (extended SQLDA),
 * DSCSQLSTT for parameters, OPNQRY or EXCSQLSTT with SQLDTA and EXTDTA,
 * CNTQRY until the end, RDBCMM. The statement layer (#53) replaces it; it
 * stays deliberately small and only covers what the type tests need.
 */

/** Connect to the default profile's server. */
export function openConnection(): Promise<Connection> {
  const s = getDb2Server('default')
  return connect({
    host: s.host,
    port: s.port,
    database: s.database,
    user: s.user,
    password: s.password,
    trace: false,
  })
}

export interface RawResult {
  columns: ColumnDescriptor[]
  rows: Row[]
  /** Row SQLCAs other than the end-of-data one: warnings. */
  warnings: SqlCa[]
  params: ColumnDescriptor[]
}

const TYPSQLDA_EXTENDED_OUTPUT = 4
const TYPSQLDA_EXTENDED_INPUT = 5
const QRYBLKSZ = 32767
const RTNEXTALL = 2

export interface RawOptions extends Partial<TypeOptions> {
  /** QRYBLKSZ: bytes per query block (512 to 32767 here). */
  blockSize?: number
}

export async function rawQuery(
  conn: Connection,
  sql: string,
  params: unknown[] = [],
  options: RawOptions = {},
): Promise<RawResult> {
  return run(conn, sql, params, options, 'query')
}

/** Run a statement without a result set (INSERT with parameters, ...) and commit. */
export async function rawExecute(conn: Connection, sql: string, params: unknown[] = []) {
  await run(conn, sql, params, {}, 'execute')
}

async function run(
  conn: Connection,
  sql: string,
  params: unknown[],
  options: RawOptions,
  mode: 'query' | 'execute',
): Promise<RawResult> {
  const session = sessionOf(conn)
  const ctx = session.sql
  const server = session.server
  const section = session.sections.acquire()
  const pkg = (w: DdmWriter) => writePkgnamcsn(w, ctx.rdbnam, section, ctx.ddmCodec)
  const sqlcaOptions = ctx.reply.sqlcard
  const req = (payload: Buffer): ChainEntry => ({ type: DssType.REQUEST, payload })
  const obj = (payload: Buffer): ChainEntry => ({
    type: DssType.OBJECT,
    payload,
    sameCorrelator: true,
  })
  const dard = (o: DdmObject) => {
    const d = parseSqldard(o.data, sqlcaOptions)
    if (d.sqlca && d.sqlca.sqlcode < 0) throw sqlError(d.sqlca)
    return d.columns
  }
  try {
    const prepare = new DdmWriter().begin(CP.PRPSQLSTT)
    pkg(prepare).paramU8(CP.RTNSQLDA, 0xf1).paramU8(CP.TYPSQLDA, TYPSQLDA_EXTENDED_OUTPUT)
    const describe = new DdmWriter().begin(CP.DSCSQLSTT)
    pkg(describe).paramU8(CP.TYPSQLDA, TYPSQLDA_EXTENDED_INPUT)
    const [prepared, described] = replyGroups(
      await session.request([
        req(prepare.end().finish()),
        obj(new DdmWriter().param(CP.SQLSTT, encodeSqlstt(sql, ctx.sqlCodec)).finish()),
        req(describe.end().finish()),
      ]),
    )
    // Without a result set (or parameters) the answer is an SQLCARD, not an SQLDARD.
    const descriptors = (group: DdmObject[]) => {
      const sqldard = group.find((o) => o.codePoint === CP.SQLDARD)
      if (sqldard) return dard(sqldard)
      checkSqlcard(group, sqlcaOptions)
      return []
    }
    const columns = descriptors(prepared!)
    const paramDescs = descriptors(described!)

    const { sqldta, extdta } = encodeSqldta(params, paramDescs.length ? paramDescs : undefined, {
      littleEndian: server.littleEndian,
    })
    const withData = params.length > 0 ? [obj(sqldta), ...extdta.map(obj)] : []
    if (mode === 'execute') {
      const exec = new DdmWriter().begin(CP.EXCSQLSTT)
      pkg(exec)
      const commit = new DdmWriter().begin(CP.RDBCMM).end().finish()
      const [replies] = replyGroups(
        await session.request([req(exec.end().finish()), ...withData, req(commit)]),
      )
      checkSqlcard(replies!, sqlcaOptions)
      return { columns, rows: [], warnings: [], params: paramDescs }
    }
    return await fetchAll(session, pkg, withData, columns, paramDescs, options)
  } finally {
    session.sections.release(section)
  }
}

async function fetchAll(
  session: ReturnType<typeof sessionOf>,
  pkg: (w: DdmWriter) => DdmWriter,
  withData: ChainEntry[],
  columns: ColumnDescriptor[],
  params: ColumnDescriptor[],
  { blockSize = QRYBLKSZ, ...types }: RawOptions,
): Promise<RawResult> {
  const ctx = session.sql
  const server = session.server
  const open = new DdmWriter().begin(CP.OPNQRY)
  pkg(open).paramU32(CP.QRYBLKSZ, blockSize).paramU8(CP.QRYCLSIMP, 1)
  let [replies] = replyGroups(
    await session.request([{ type: DssType.REQUEST, payload: open.end().finish() }, ...withData]),
  )
  const instance = queryInstance(replies!)
  const descriptor = replies!.filter((o) => o.codePoint === CP.QRYDSC)
  if (descriptor.length === 0) checkSqlcard(replies!, ctx.reply.sqlcard)
  const decoder = new RowDecoder(parseRowDescriptor(descriptor.map((o) => o.data)), {
    littleEndian: server.littleEndian,
    ccsids: server.ccsids,
    sqlcaCodec: getCodec(server.ccsids.sbc ?? 1208),
    types,
  })
  const rows: Row[] = []
  const warnings: SqlCa[] = []
  for (;;) {
    let ended = false
    for (const o of replies!) {
      if (o.codePoint === CP.QRYDTA) {
        for (const ca of decoder.pushQrydta(o.data)) {
          if (ca.sqlcode < 0) throw sqlError(ca)
          if (ca.sqlcode === 100) ended = true
          else warnings.push(ca)
        }
      } else if (o.codePoint === CP.EXTDTA) decoder.pushExtdta(o.data)
      else if (o.codePoint === CP.ENDQRYRM) ended = true
    }
    rows.push(...decoder.takeRows())
    if (ended) break
    const fetch = new DdmWriter().begin(CP.CNTQRY)
    pkg(fetch).paramU32(CP.QRYBLKSZ, blockSize).paramU64(CP.QRYINSID, instance)
    fetch.paramU8(CP.RTNEXTDTA, RTNEXTALL)
    ;[replies] = replyGroups(
      await session.request([{ type: DssType.REQUEST, payload: fetch.end().finish() }]),
    )
  }
  decoder.finish()
  return { columns, rows, warnings, params }
}

/** QRYINSID from OPNQRYRM, which CNTQRY must repeat. */
function queryInstance(replies: DdmObject[]): bigint {
  const rm = replies.find((o) => o.codePoint === CP.OPNQRYRM)
  const id = rm && parameterMap(rm).get(CP.QRYINSID)
  return id ? readU64(id) : 0n
}

function checkSqlcard(replies: DdmObject[], options: Parameters<typeof parseSqlcard>[1]) {
  for (const o of replies) {
    if (o.codePoint !== CP.SQLCARD) continue
    const sqlca = parseSqlcard(o.data, options)
    if (sqlca && sqlca.sqlcode < 0) throw sqlError(sqlca)
  }
  const rm = replies.find((o) => o.codePoint !== CP.SQLCARD && o.codePoint !== CP.RDBUPDRM)
  if (rm && rm.codePoint !== CP.ENDUOWRM && rm.codePoint !== CP.OPNQRYRM) {
    throw new Db2Error(`unexpected reply X'${rm.codePoint.toString(16)}'`)
  }
}
