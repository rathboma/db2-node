import { describe, expect, it } from 'vitest'
import { Connection } from '../../../src/client/connection'
import { Pool, createPool } from '../../../src/client/pool'
import { Db2Error } from '../../../src/errors'
import { CP } from '../../../src/protocol/ddm'
import { Session, normalizeOptions } from '../../../src/session'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'
import { endChain, enduowReplies, excsqlimmReplies, sqlcard } from '../../helpers/sql-replies'

const connectOptions = {
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  securityMechanism: 'USRIDPWD' as const,
  trace: false,
}
const FIRST_ID = 5
const tick = () => new Promise((r) => setTimeout(r, 5))

/** One EXCSQLIMM + RDBCMM round trip (autocommit) on correlation ids from `id`. */
const autocommitStatement = (id: number): RoundTrip => ({
  commands: [CP.EXCSQLIMM, CP.RDBCMM],
  replies: [...excsqlimmReplies(id, sqlcard(0, '00000', 1)), ...enduowReplies(id + 1)],
})

/**
 * A pool whose connections are scripted sessions. Each new connection gets
 * the next script from `scripts` (after the connect fixture).
 */
function scriptedPool(scripts: RoundTrip[][], options: ConstructorParameters<typeof Pool>[1] = {}) {
  const servers: ReturnType<typeof scriptedServer>[] = []
  let opened = 0
  const open = async () => {
    const script = scripts[opened++]
    if (!script) throw new Db2Error('no more scripted connections')
    const server = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex'), ...script])
    servers.push(server)
    const session = await Session.open(server.transport, normalizeOptions(connectOptions))
    return Connection.fromSession(session)
  }
  const pool = new Pool(connectOptions, { validateAfter: 60_000, ...options }, open)
  return { pool, servers, opened: () => opened }
}

describe('Pool', () => {
  it('reuses a released connection', async () => {
    const { pool, opened } = scriptedPool([
      [autocommitStatement(FIRST_ID), autocommitStatement(FIRST_ID + 2)],
    ])
    await pool.execute('DELETE FROM T')
    await tick()
    await pool.execute('DELETE FROM T')
    await tick()
    expect(opened()).toBe(1)
    expect(pool.stats).toEqual({ size: 1, idle: 1, leased: 0, waiting: 0 })
    await pool.close()
  })

  it('makes callers wait beyond max and hands over released connections', async () => {
    const { pool } = scriptedPool([[]], { max: 1 })
    const first = await pool.acquire()
    const waiting = pool.acquire()
    await tick()
    expect(pool.stats.waiting).toBe(1)
    pool.release(first)
    expect(await waiting).toBe(first)
    pool.release(first)
    await pool.close()
  })

  it('rejects waiters on timeout, on abort and when closed', async () => {
    const { pool } = scriptedPool([[]], { max: 1, acquireTimeout: 20 })
    const held = await pool.acquire()
    await expect(pool.acquire()).rejects.toThrow(/within 20 ms/)
    const controller = new AbortController()
    const aborted = pool.acquire({ signal: controller.signal })
    controller.abort(new Error('give up'))
    await expect(aborted).rejects.toThrow('give up')
    const pending = pool.acquire()
    await pool.close()
    await expect(pending).rejects.toThrow(/closed/)
    await expect(pool.acquire()).rejects.toThrow(/closed/)
    pool.release(held)
    await tick()
    expect(held.closed).toBe(true)
  })

  it('refuses to release a connection it did not lease', async () => {
    const { pool } = scriptedPool([[]])
    const conn = await pool.acquire()
    pool.release(conn)
    expect(() => pool.release(conn)).toThrow(/not leased/)
    await pool.close()
  })

  it('rolls back and restores settings on release', async () => {
    const { pool, servers } = scriptedPool([
      [
        { commands: [CP.EXCSQLIMM], replies: endChain(excsqlimmReplies(FIRST_ID, sqlcard(0))) },
        { commands: [CP.RDBRLLBCK], replies: enduowReplies(FIRST_ID + 1, 2) },
      ],
    ])
    const conn = await pool.acquire()
    await conn.setAutocommit(false)
    conn.isolation = 'RR'
    await conn.execute('INSERT INTO T VALUES (1)')
    pool.release(conn)
    const again = await pool.acquire()
    expect(again).toBe(conn)
    expect([again.autocommit, again.isolation]).toEqual([true, 'CS'])
    expect(servers[0]!.done()).toBe(true)
    pool.release(again)
    await pool.close()
  })

  it('closes a connection it cannot reset and opens a new one', async () => {
    const set = {
      commands: [CP.EXCSQLSET],
      replies: endChain(excsqlimmReplies(FIRST_ID, sqlcard(0), false)),
    }
    const { pool, opened } = scriptedPool([[set], []], { max: 1 })
    const first = await pool.acquire()
    await first.setSchema('APP')
    pool.release(first)
    const next = await pool.acquire()
    expect(next).not.toBe(first)
    expect(first.closed).toBe(true)
    expect(opened()).toBe(2)
    pool.release(next)
    await pool.close()
  })

  it('validates stale idle connections and drops ones that fail', async () => {
    const { pool, servers, opened } = scriptedPool([[{ commands: [CP.RDBCMM], replies: [] }], []], {
      validateAfter: 0,
    })
    const first = await pool.acquire()
    pool.release(first)
    await tick()
    servers[0]!.peer.fail(new Error('gone'))
    const next = await pool.acquire()
    expect(next).not.toBe(first)
    expect(opened()).toBe(2)
    pool.release(next)
    await pool.close()
  })

  it('forgets idle connections the server closes and trims idle ones above min', async () => {
    const { pool } = scriptedPool([[], [], []], { idleTimeout: 20, min: 1 })
    const [a, b] = [await pool.acquire(), await pool.acquire()]
    pool.release(a)
    pool.release(b)
    await tick()
    expect(pool.stats.idle).toBe(2)
    await new Promise((r) => setTimeout(r, 40))
    expect(pool.stats.idle).toBe(1)
    const kept = [a, b].find((c) => !c.closed)!
    kept.close()
    await tick()
    expect(pool.stats.idle).toBe(0)
    await pool.close()
  })

  it('checks its options', () => {
    expect(() => createPool(connectOptions, { max: 0 })).toThrow(/max/)
    expect(() => createPool(connectOptions, { min: 3, max: 2 })).toThrow(/min/)
    expect(() => createPool(connectOptions, { idleTimeout: -1 })).toThrow(/idleTimeout/)
    expect(() => createPool(connectOptions, null as never)).toThrow(TypeError)
  })
})
