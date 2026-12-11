import { describe, expect, it } from 'vitest'
import { Connection } from '../../../src/client/connection'
import { Db2CancelledError, Db2Error, Db2SqlError } from '../../../src/errors'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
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
const FIRST_ID = 5

async function connected(extra: RoundTrip[]) {
  const server = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex'), ...extra])
  const session = await Session.open(server.transport, options)
  return { server, session, conn: Connection.fromSession(session) }
}

/** An EXCSQLIMM alone (autocommit off), answered on `id`. */
const statement = (id: number, card = sqlcard(0, '00000', 1), updated = true): RoundTrip => ({
  commands: [CP.EXCSQLIMM],
  replies: endChain(excsqlimmReplies(id, card, updated)),
})
const commitTrip = (id: number, disposition = 1): RoundTrip => ({
  commands: [CP.RDBCMM],
  replies: enduowReplies(id, disposition),
})
const rollbackTrip = (id: number): RoundTrip => ({
  commands: [CP.RDBRLLBCK],
  replies: enduowReplies(id, 2),
})

/** The package id and RDBCMTOK byte of the EXCSQLIMM in a sent chain. */
function sentExcsqlimm(bytes: Buffer) {
  const cmd = readDdmObjects(decodeDssFrames(bytes)[0]!.payload)[0]!
  const params = readDdmObjects(cmd.data)
  const pkg = Buffer.from(params.find((p) => p.codePoint === CP.PKGNAMCSN)!.data)
  const packageId = Buffer.from(pkg.subarray(36, 44)).toString('hex')
  return { packageId, rdbcmtok: params.find((p) => p.codePoint === CP.RDBCMTOK)!.data[0] }
}
/** SYSSH1/2/... in EBCDIC 500, as hex. */
const pkgHex = (digit: number) =>
  Buffer.from([0xe2, 0xe8, 0xe2, 0xe2, 0xc8, 0xf0 + digit, 0xf0, 0xf2]).toString('hex')

describe('Connection.transaction', () => {
  it('runs statements without autocommit, refuses SQL COMMIT, then commits', async () => {
    const { server, session, conn } = await connected([
      statement(FIRST_ID),
      statement(FIRST_ID + 1, sqlcard(0, '00000', 2), false),
      commitTrip(FIRST_ID + 2),
    ])
    const result = await conn.transaction(async (tx) => {
      expect(conn.autocommit).toBe(false)
      await tx.execute('INSERT INTO T VALUES (1)')
      const r = await conn.execute('UPDATE T SET A = 2')
      return r.rowCount
    })
    expect(result).toBe(2)
    expect(server.done()).toBe(true)
    expect(sentExcsqlimm(server.sent.at(-3)!).rdbcmtok).toBe(0xf0)
    expect(session.autocommit).toBe(true)
    expect(session.transaction.sqlCommitAllowed).toBe(true)
    expect(session.transaction.uncommittedUpdates).toBe(false)
  })

  it('rolls back and rethrows when the callback throws', async () => {
    const { server, conn } = await connected([statement(FIRST_ID), rollbackTrip(FIRST_ID + 1)])
    const boom = new Error('boom')
    await expect(
      conn.transaction(async (tx) => {
        await tx.execute('INSERT INTO T VALUES (1)')
        throw boom
      }),
    ).rejects.toBe(boom)
    expect(server.done()).toBe(true)
  })

  it('fails when the server rolls back the commit', async () => {
    const { server, conn } = await connected([
      statement(FIRST_ID),
      commitTrip(FIRST_ID + 1, 2),
      rollbackTrip(FIRST_ID + 2),
    ])
    await expect(conn.transaction((tx) => tx.execute('INSERT INTO T VALUES (1)'))).rejects.toThrow(
      /rolled back/,
    )
    expect(server.done()).toBe(true)
  })

  it('refuses to commit after the server rolled back the unit of work (-911)', async () => {
    const sqlerrrm = ddm(CP.SQLERRRM, ddm(CP.SVRCOD, Buffer.from([0, 8])))
    const { server, conn } = await connected([
      {
        commands: [CP.EXCSQLIMM],
        replies: [
          dss(sqlerrrm, { type: 2, correlationId: FIRST_ID, chained: true, sameCorrelator: true }),
          dss(sqlcard(-911, '40001', 0, ['2']), { type: 3, correlationId: FIRST_ID }),
        ],
      },
      rollbackTrip(FIRST_ID + 1),
    ])
    const err = await conn
      .transaction(async (tx) => {
        await tx.execute('UPDATE T SET A = 1').catch(() => {})
        await tx.execute('UPDATE T SET A = 2')
      })
      .catch((e) => e)
    expect(err).toBeInstanceOf(Db2Error)
    expect(err.message).toMatch(/rolled back the transaction/)
    expect(err.cause).toBeInstanceOf(Db2SqlError)
    expect(server.done()).toBe(true)
  })

  it('notices a server rollback (ABNUOWRM) even when the error was caught', async () => {
    const abnuowrm = ddm(CP.ABNUOWRM, ddm(CP.SVRCOD, Buffer.from([0, 8])))
    const { server, session, conn } = await connected([
      statement(FIRST_ID),
      {
        commands: [CP.EXCSQLIMM],
        replies: [
          dss(abnuowrm, {
            type: 2,
            correlationId: FIRST_ID + 1,
            chained: true,
            sameCorrelator: true,
          }),
          dss(sqlcard(-911, '40001', 0, ['68']), { type: 3, correlationId: FIRST_ID + 1 }),
        ],
      },
      rollbackTrip(FIRST_ID + 2),
    ])
    let caught: unknown
    const err = await conn
      .transaction(async (tx) => {
        await tx.execute('INSERT INTO T VALUES (1)')
        caught = await conn.execute('UPDATE T SET A = 1').catch((e) => e)
      })
      .catch((e) => e)
    expect(caught).toBeInstanceOf(Db2SqlError)
    expect(caught).toMatchObject({ code: 'ROLLED_BACK', reply: 'ABNUOWRM' })
    expect(err).toBeInstanceOf(Db2Error)
    expect(err.message).toMatch(/rolled back the transaction/)
    expect(session.transaction.uncommittedUpdates).toBe(false)
    expect(server.done()).toBe(true)
  })

  it('waits for queued statements before checking for uncommitted changes', async () => {
    const { conn } = await connected([statement(FIRST_ID), rollbackTrip(FIRST_ID + 1)])
    await conn.setAutocommit(false)
    const insert = conn.execute('INSERT INTO T VALUES (1)')
    await expect(conn.transaction(async () => {})).rejects.toThrow(/uncommitted changes/)
    await insert
    expect(conn.autocommit).toBe(false)
    await conn.rollback()
  })

  it('waits for statements the callback did not await before committing', async () => {
    const { server, conn } = await connected([statement(FIRST_ID), commitTrip(FIRST_ID + 1)])
    let pending: Promise<unknown> | undefined
    await conn.transaction((tx) => {
      pending = tx.execute('INSERT INTO T VALUES (1)')
    })
    await expect(pending).resolves.toMatchObject({ rowCount: 1 })
    expect(server.done()).toBe(true)
  })

  it('uses the isolation given for the transaction only', async () => {
    const { server, conn } = await connected([
      statement(FIRST_ID),
      commitTrip(FIRST_ID + 1),
      {
        commands: [CP.EXCSQLIMM, CP.RDBCMM],
        replies: [...excsqlimmReplies(FIRST_ID + 2, sqlcard(0)), ...enduowReplies(FIRST_ID + 3)],
      },
    ])
    await conn.transaction(
      async (tx) => {
        expect(tx.isolation).toBe('RR')
        await tx.execute('DELETE FROM T')
      },
      { isolation: 'RR' },
    )
    expect(sentExcsqlimm(server.sent.at(-2)!).packageId).toBe(pkgHex(4))
    expect(conn.isolation).toBe('CS')
    conn.isolation = 'UR'
    await conn.execute('DELETE FROM T')
    expect(sentExcsqlimm(server.sent.at(-1)!).packageId).toBe(pkgHex(1))
  })

  it('refuses nested transactions and settings changes while one runs', async () => {
    const { conn } = await connected([commitTrip(FIRST_ID)])
    await conn.transaction(async () => {
      await expect(conn.transaction(async () => {})).rejects.toThrow(/while a transaction/)
      expect(() => (conn.isolation = 'UR')).toThrow(/while a transaction/)
      await expect(conn.setAutocommit(false)).rejects.toThrow(/while a transaction/)
      await expect(conn.commit()).rejects.toThrow(/while a transaction/)
      await expect(conn.rollback()).rejects.toThrow(/while a transaction/)
    })
  })

  it('refuses statements on a transaction that has ended', async () => {
    const { conn } = await connected([commitTrip(FIRST_ID)])
    let saved: Parameters<Parameters<Connection['transaction']>[0]>[0] | undefined
    await conn.transaction((tx) => {
      saved = tx
    })
    await expect(saved!.execute('DELETE FROM T')).rejects.toThrow(/already ended/)
  })

  it('refuses to start over uncommitted changes when autocommit is off', async () => {
    const { conn } = await connected([statement(FIRST_ID), rollbackTrip(FIRST_ID + 1)])
    await conn.setAutocommit(false)
    await conn.execute('INSERT INTO T VALUES (1)')
    await expect(conn.transaction(async () => {})).rejects.toThrow(/uncommitted changes/)
    await conn.rollback()
    expect(conn.autocommit).toBe(false)
  })
})

describe('Connection cancellation', () => {
  it('reports a statement cancelled while queued as Db2CancelledError', async () => {
    const { conn } = await connected([{ commands: [CP.EXCSQLIMM, CP.RDBCMM], replies: [] }])
    void conn.execute('DELETE FROM T').catch(() => {})
    const queued = await conn.execute('DELETE FROM T', { timeout: 10 }).catch((e) => e)
    expect(queued).toBeInstanceOf(Db2CancelledError)
    expect(queued).toMatchObject({ code: 'CANCELLED', timedOut: true })
    const controller = new AbortController()
    const aborted = conn.execute('DELETE FROM T', { signal: controller.signal }).catch((e) => e)
    controller.abort(new Error('stop'))
    expect(await aborted).toMatchObject({ code: 'CANCELLED', timedOut: false })
    expect(conn.cancel()).toBe(true)
  })
})

describe('Connection autocommit', () => {
  it('commits the open unit of work when autocommit is turned back on', async () => {
    const { server, conn } = await connected([statement(FIRST_ID), commitTrip(FIRST_ID + 1)])
    await conn.setAutocommit(false)
    await conn.execute('INSERT INTO T VALUES (1)')
    await conn.setAutocommit(true)
    await conn.setAutocommit(true)
    expect(conn.autocommit).toBe(true)
    expect(server.done()).toBe(true)
  })

  it('validates its arguments', async () => {
    const { conn } = await connected([])
    await expect(conn.setAutocommit('yes' as never)).rejects.toThrow(TypeError)
    await expect(conn.execute('DELETE FROM T', { timeout: -1 })).rejects.toThrow(RangeError)
    await expect(conn.setSchema('X', { timeout: 0 })).rejects.toThrow(RangeError)
    expect(() => (conn.isolation = 'NC' as never)).toThrow(RangeError)
    await expect(conn.transaction('x' as never)).rejects.toThrow(TypeError)
    await expect(conn.transaction(async () => {}, { isolation: 'NC' as never })).rejects.toThrow(
      RangeError,
    )
  })
})
