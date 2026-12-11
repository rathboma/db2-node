import { describe, expect, it } from 'vitest'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
import { Cursor, looksLikeQuery } from '../../../src/statement'
import { loadConversation } from '../../helpers/hex-fixtures'
import { ddm, dss } from '../../helpers/ddm-build'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'
import { nullSqlcard, sqlcard } from '../../helpers/sql-replies'

const options = normalizeOptions({
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  securityMechanism: 'USRIDPWD',
  trace: false,
})
const FIRST_ID = 5

async function connected(extra: RoundTrip[] = []) {
  const server = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex'), ...extra])
  const session = await Session.open(server.transport, options)
  session.autocommit = false
  return { server, session }
}

/** The OPNQRY reply IBM's CLP got for `SELECT ID, C_INTEGER, C_VARCHAR ... ORDER BY ID`. */
function recordedOpenReply() {
  const recv = loadConversation('recorded/simple-query.hex').filter((c) => c.direction === 'recv')
  for (const chunk of recv) {
    const objects = decodeDssFrames(chunk.bytes).flatMap((d) => readDdmObjects(d.payload))
    if (objects.some((o) => o.codePoint === CP.OPNQRYRM)) return objects
  }
  throw new Error('no OPNQRYRM in fixture')
}

const target = (session: Session) => ({
  rdbnam: 'TESTDB',
  section: session.sections.acquire(),
  ddmCodec: session.sql.ddmCodec,
})

const columns = ['ID', 'C_INTEGER', 'C_VARCHAR'].map((name) => ({ name }) as never)

describe('Cursor', () => {
  it('reads the rows of a recorded OPNQRY reply and closes the cursor', async () => {
    const { server, session } = await connected([
      {
        commands: [CP.CLSQRY],
        replies: [dss(nullSqlcard(), { type: 3, correlationId: FIRST_ID })],
      },
    ])
    const t = target(session)
    let released = 0
    const cursor = await Cursor.fromOpenReplies(
      session,
      t,
      columns,
      recordedOpenReply(),
      {},
      () => {
        released++
        session.sections.release(t.section)
      },
    )
    const rows = []
    for await (const row of cursor) rows.push(row)
    expect(rows).toHaveLength(3)
    expect(rows).toEqual([
      { ID: 1, C_INTEGER: null, C_VARCHAR: null },
      { ID: 2, C_INTEGER: 123456, C_VARCHAR: 'héllo wörld €' },
      { ID: 3, C_INTEGER: -2147483648, C_VARCHAR: '' },
    ])
    // The row SQLCA +100 ended the rows but the cursor was still open: CLSQRY was sent.
    expect(server.done()).toBe(true)
    expect(released).toBe(1)
    expect(session.sections.inUse).toBe(0)
    expect(cursor.done).toBe(true)
  })

  it('returns rows in arrays when asked', async () => {
    const { session } = await connected([
      {
        commands: [CP.CLSQRY],
        replies: [dss(nullSqlcard(), { type: 3, correlationId: FIRST_ID })],
      },
    ])
    const t = target(session)
    const cursor = await Cursor.fromOpenReplies(
      session,
      t,
      columns,
      recordedOpenReply(),
      { rowMode: 'array' },
      () => {},
    )
    const rows = await cursor.nextRows()
    expect(rows).toHaveLength(3)
    expect(Array.isArray(rows[0])).toBe(true)
    expect(await cursor.nextRows()).toEqual([])
  })

  it('throws the SQL error of a failed open and gives the section back', async () => {
    const { session } = await connected()
    const t = target(session)
    const replies = readDdmObjects(
      Buffer.concat([
        ddm(CP.OPNQFLRM, ddm(CP.SVRCOD, Buffer.from([0, 8]))),
        sqlcard(-204, '42704', 0, ['X.Y']),
      ]),
    )
    let released = false
    await expect(
      Cursor.fromOpenReplies(session, t, columns, replies, {}, () => (released = true)),
    ).rejects.toMatchObject({ name: 'Db2SqlError', sqlcode: -204, reply: 'OPNQFLRM' })
    expect(released).toBe(true)
  })

  it('refuses rows without a descriptor', async () => {
    const { session } = await connected()
    const replies = readDdmObjects(
      Buffer.concat([ddm(CP.OPNQRYRM, ddm(CP.SVRCOD, Buffer.from([0, 0])))]),
    )
    await expect(
      Cursor.fromOpenReplies(session, target(session), columns, replies, {}, () => {}),
    ).rejects.toThrow(/QRYDSC/)
  })
})

/** The recorded reply with its end-of-data row SQLCA (+100) turned into -801. */
function withRowError() {
  return recordedOpenReply().map((o) => {
    if (o.codePoint !== CP.QRYDTA) return o
    const data = Buffer.from(o.data)
    const at = data.indexOf(Buffer.from('006400000030323030305351', 'hex'))
    data.writeInt32LE(-801, at + 1)
    data.write('22012', at + 5, 'latin1')
    return { ...o, data }
  })
}

describe('Cursor errors and commits', () => {
  it('returns the rows before a row error, then throws it and closes', async () => {
    const { session } = await connected([
      {
        commands: [CP.CLSQRY],
        replies: [dss(nullSqlcard(), { type: 3, correlationId: FIRST_ID })],
      },
    ])
    const t = target(session)
    const cursor = await Cursor.fromOpenReplies(session, t, columns, withRowError(), {}, () =>
      session.sections.release(t.section),
    )
    const rows: unknown[] = []
    const err = await (async () => {
      for await (const row of cursor) rows.push(row)
    })().catch((e: unknown) => e)
    expect(rows).toHaveLength(3)
    expect(err).toMatchObject({ name: 'Db2SqlError', sqlcode: -801 })
    expect(session.sections.inUse).toBe(0)
  })

  it('serialises overlapping reads', async () => {
    const { session } = await connected([
      {
        commands: [CP.CLSQRY],
        replies: [dss(nullSqlcard(), { type: 3, correlationId: FIRST_ID })],
      },
    ])
    const cursor = await Cursor.fromOpenReplies(
      session,
      target(session),
      columns,
      recordedOpenReply(),
      {},
      () => {},
    )
    const got = await Promise.all([cursor.next(), cursor.next(), cursor.next(), cursor.next()])
    expect(got.map((r) => (r as { ID: number } | undefined)?.ID)).toEqual([1, 2, 3, undefined])
  })
})

describe('looksLikeQuery', () => {
  it('recognises queries after comments and parentheses', () => {
    expect(looksLikeQuery('select 1 from x')).toBe(true)
    expect(looksLikeQuery('  -- note\n /* c */ (WITH t AS (VALUES 1) SELECT * FROM t)')).toBe(true)
    expect(looksLikeQuery('VALUES 1')).toBe(true)
    expect(looksLikeQuery('INSERT INTO t SELECT * FROM u')).toBe(false)
    expect(looksLikeQuery('CALL p()')).toBe(false)
    expect(looksLikeQuery('selection')).toBe(false)
  })
})
