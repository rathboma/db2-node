import { describe, expect, it } from 'vitest'
import { Db2SqlError } from '../../../src/errors'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
import { commit, executeImmediate, rollback } from '../../../src/statement'
import { ddm, dss } from '../../helpers/ddm-build'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'
import { endChain, enduowReplies, excsqlimmReplies, sqlcard } from '../../helpers/sql-replies'

const options = normalizeOptions({
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  securityMechanism: 'USRIDPWD',
  trace: false,
})

/** The connect fixture uses correlation ids 1-4, so the first statement gets 5. */
const FIRST_ID = 5

async function connected(extra: RoundTrip[]) {
  const server = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex'), ...extra])
  const session = await Session.open(server.transport, options)
  return { server, session }
}

const sentObjects = (bytes: Buffer) =>
  decodeDssFrames(bytes).map((d) => ({ dss: d, objects: readDdmObjects(d.payload) }))

describe('executeImmediate', () => {
  it('sends EXCSQLIMM, SQLSTT and RDBCMM in one chain and returns the row count', async () => {
    const { server, session } = await connected([
      {
        commands: [CP.EXCSQLIMM, CP.RDBCMM],
        replies: [
          ...excsqlimmReplies(FIRST_ID, sqlcard(0, '00000', 2)),
          ...enduowReplies(FIRST_ID + 1),
        ],
      },
    ])
    const result = await executeImmediate(session, "INSERT INTO T VALUES (1, 'é')")
    expect(result).toEqual({ rowCount: 2, warnings: [] })
    const sent = sentObjects(server.sent.at(-1)!)
    expect(sent.map((s) => [s.dss.type, s.dss.correlationId, s.objects[0]!.codePoint])).toEqual([
      [1, FIRST_ID, CP.EXCSQLIMM],
      [3, FIRST_ID, CP.SQLSTT],
      [1, FIRST_ID + 1, CP.RDBCMM],
    ])
    const sqlstt = sent[1]!.objects[0]!.data
    expect(Buffer.from(sqlstt).toString('hex')).toBe(
      '000000001e' + Buffer.from("INSERT INTO T VALUES (1, 'é')").toString('hex') + 'ff',
    )
    // PKGNAMCSN: RDBNAM, collection, package (EBCDIC 500), ASCII token, section.
    const pkg = readDdmObjects(sent[0]!.objects[0]!.data)[0]!
    expect(pkg.codePoint).toBe(CP.PKGNAMCSN)
    expect(pkg.data).toHaveLength(64)
    expect(Buffer.from(pkg.data.subarray(54, 62)).toString('latin1')).toBe('SYSLVL01')
    expect(Buffer.from(pkg.data.subarray(62)).readUInt16BE()).toBe(65)
    expect(session.sections.inUse).toBe(0)
  })

  it('reports warnings and skips the commit with autocommit off', async () => {
    const { server, session } = await connected([
      {
        commands: [CP.EXCSQLIMM],
        replies: endChain(excsqlimmReplies(FIRST_ID, sqlcard(513, '01504', 3, ['T']))),
      },
    ])
    session.autocommit = false
    const result = await executeImmediate(session, 'UPDATE T SET A = 1')
    expect(result.rowCount).toBe(3)
    expect(result.warnings).toEqual([
      { sqlcode: 513, sqlstate: '01504', messageId: 'SQL0513W', tokens: ['T'] },
    ])
    expect(server.done()).toBe(true)
  })

  it('throws Db2SqlError for a negative SQLCODE and releases the section', async () => {
    const { session } = await connected([
      {
        commands: [CP.EXCSQLIMM, CP.RDBCMM],
        replies: [
          ...excsqlimmReplies(FIRST_ID, sqlcard(-204, '42704', 0, ['DB2NODE.NOPE']), false),
          ...enduowReplies(FIRST_ID + 1),
        ],
      },
    ])
    const err = await executeImmediate(session, 'DROP TABLE DB2NODE.NOPE').catch((e) => e)
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({
      code: 'UNDEFINED_OBJECT',
      sqlcode: -204,
      sqlstate: '42704',
      tokens: ['DB2NODE.NOPE'],
      message: 'SQL0204N SQLCODE=-204, SQLSTATE=42704. Tokens: "DB2NODE.NOPE".',
    })
    expect(session.sections.inUse).toBe(0)
    expect(session.state).toBe('ready')
  })

  it('keeps the statement error when the server skips the commit after it', async () => {
    const sqlerrrm = ddm(CP.SQLERRRM, ddm(CP.SVRCOD, Buffer.from([0, 8])))
    const { session } = await connected([
      {
        commands: [CP.EXCSQLIMM, CP.RDBCMM],
        replies: [
          dss(sqlerrrm, { type: 2, correlationId: FIRST_ID, chained: true, sameCorrelator: true }),
          dss(sqlcard(-911, '40001', 0, ['2']), { type: 3, correlationId: FIRST_ID }),
        ],
      },
    ])
    const err = await executeImmediate(session, 'UPDATE T SET A = 1').catch((e) => e)
    expect(err).toMatchObject({ name: 'Db2SqlError', code: 'ROLLED_BACK', reply: 'SQLERRRM' })
    expect(session.state).toBe('ready')
  })

  it('runs more queued statements than there are sections', async () => {
    const trips = Array.from({ length: 200 }, (_, i) => ({
      commands: [CP.EXCSQLIMM, CP.RDBCMM],
      replies: [
        ...excsqlimmReplies(FIRST_ID + 2 * i, sqlcard(0, '00000', 1)),
        ...enduowReplies(FIRST_ID + 2 * i + 1),
      ],
    }))
    const { session } = await connected(trips)
    const results = await Promise.all(trips.map(() => executeImmediate(session, 'DELETE FROM T')))
    expect(results.every((r) => r.rowCount === 1)).toBe(true)
  })

  it('fails the session when aborted after sending', async () => {
    const { session } = await connected([{ commands: [CP.EXCSQLIMM, CP.RDBCMM], replies: [] }])
    const controller = new AbortController()
    const pending = executeImmediate(session, 'DELETE FROM T', { signal: controller.signal })
    await new Promise((r) => setImmediate(r))
    controller.abort(new Error('stop'))
    await expect(pending).rejects.toThrow('stop')
    expect(session.state).toBe('failed')
  })

  it('reports a commit the server rolled back', async () => {
    const { session } = await connected([
      { commands: [CP.RDBCMM], replies: enduowReplies(FIRST_ID, 2) },
    ])
    await expect(commit(session)).rejects.toThrow(/rolled back/)
  })

  it('commits and rolls back on request', async () => {
    const { session } = await connected([
      { commands: [CP.RDBCMM], replies: enduowReplies(FIRST_ID) },
      { commands: [CP.RDBRLLBCK], replies: enduowReplies(FIRST_ID + 1, 2) },
    ])
    await commit(session)
    await rollback(session)
    expect(session.state).toBe('ready')
  })
})
