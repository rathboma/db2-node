import { describe, expect, it } from 'vitest'
import { Connection, sessionOf } from '../../../src/client/connection'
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
    const { pool, opened } = scriptedPool([[]], { max: 1 })
    const first = await pool.acquire()
    const session = sessionOf(first)
    const waiting = pool.acquire()
    await tick()
    expect(pool.stats.waiting).toBe(1)
    pool.release(first)
    const second = await waiting
    expect(second).not.toBe(first)
    expect(sessionOf(second)).toBe(session)
    expect(opened()).toBe(1)
    pool.release(second)
    await pool.close()
  })

  it('revokes a released handle', async () => {
    const { pool } = scriptedPool([[]])
    const conn = await pool.acquire()
    pool.release(conn)
    await expect(conn.execute('DELETE FROM T')).rejects.toThrow(/released to its pool/)
    expect(() => conn.isolation).toThrow(/released to its pool/)
    expect(() => pool.release(conn)).toThrow(/not leased/)
    await pool.close()
  })

  it('rejects waiters on timeout, on abort and when closed', async () => {
    const { pool } = scriptedPool([[]], { max: 1, acquireTimeout: 20 })
    const held = await pool.acquire()
    const session = sessionOf(held)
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
    expect(session.state).toBe('closed')
  })

  it('rolls back and restores settings on release', async () => {
    const { pool, servers } = scriptedPool(
      [
        [
          { commands: [CP.EXCSQLIMM], replies: endChain(excsqlimmReplies(FIRST_ID, sqlcard(0))) },
          { commands: [CP.RDBRLLBCK], replies: enduowReplies(FIRST_ID + 1, 2) },
        ],
      ],
      { max: 1 },
    )
    const conn = await pool.acquire()
    const session = sessionOf(conn)
    await conn.setAutocommit(false)
    conn.isolation = 'RR'
    await conn.execute('INSERT INTO T VALUES (1)')
    pool.release(conn)
    const again = await pool.acquire()
    expect(sessionOf(again)).toBe(session)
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
    const session = sessionOf(first)
    await first.setSchema('APP')
    pool.release(first)
    const next = await pool.acquire()
    expect(sessionOf(next)).not.toBe(session)
    expect(session.state).toBe('closed')
    expect(opened()).toBe(2)
    pool.release(next)
    await pool.close()
  })

  it('validates stale idle connections and drops ones that fail', async () => {
    const { pool, servers, opened } = scriptedPool([[{ commands: [CP.RDBCMM], replies: [] }], []], {
      validateAfter: 0,
    })
    const first = await pool.acquire()
    const session = sessionOf(first)
    pool.release(first)
    await tick()
    servers[0]!.peer.fail(new Error('gone'))
    const next = await pool.acquire()
    expect(sessionOf(next)).not.toBe(session)
    expect(opened()).toBe(2)
    pool.release(next)
    await pool.close()
  })

  it('forgets idle connections the server closes and keeps min idle ones', async () => {
    const { pool } = scriptedPool([[], [], []], { idleTimeout: 20, min: 1 })
    const [a, b] = [await pool.acquire(), await pool.acquire()]
    const sessions = [sessionOf(a), sessionOf(b)]
    pool.release(a)
    pool.release(b)
    await tick()
    expect(pool.stats.idle).toBe(2)
    await new Promise((r) => setTimeout(r, 40))
    expect(pool.stats.idle).toBe(1)
    const kept = sessions.find((s) => s.state === 'ready')!
    await kept.close()
    await tick()
    expect(pool.stats.idle).toBe(0)
    await pool.close()
  })

  it('serves waiters when an open fails', async () => {
    let attempt = 0
    const server = () => scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex')])
    const open = async () => {
      attempt++
      await tick()
      if (attempt === 1) throw new Db2Error('network blip')
      const s = server()
      return Connection.fromSession(
        await Session.open(s.transport, normalizeOptions(connectOptions)),
      )
    }
    const pool = new Pool(connectOptions, { max: 1, acquireTimeout: 1000 }, open)
    const first = pool.acquire()
    const second = pool.acquire()
    await expect(first).rejects.toThrow('network blip')
    const conn = await second
    expect(conn).toBeInstanceOf(Connection)
    pool.release(conn)
    await pool.close()
  })

  it('does not lose a slot when a waiter gives up while its replacement opens', async () => {
    let opens = 0
    const open = async () => {
      opens++
      if (opens > 1) await new Promise((r) => setTimeout(r, 40))
      const s = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex')])
      return Connection.fromSession(
        await Session.open(s.transport, normalizeOptions(connectOptions)),
      )
    }
    const pool = new Pool(connectOptions, { max: 1, acquireTimeout: 20 }, open)
    const held = await pool.acquire()
    const waiting = pool.acquire()
    await tick()
    await sessionOf(held).close()
    pool.release(held)
    await expect(waiting).rejects.toThrow(/within 20 ms/)
    await new Promise((r) => setTimeout(r, 60))
    expect(pool.stats).toMatchObject({ size: 1, idle: 1, leased: 0 })
    const next = await pool.acquire()
    pool.release(next)
    await pool.close()
  })

  it('gives every waiter its own try when replacements fail', async () => {
    let opens = 0
    const open = async () => {
      opens++
      await tick()
      if (opens > 1) throw new Db2Error(`open ${opens} failed`)
      const s = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex')])
      return Connection.fromSession(
        await Session.open(s.transport, normalizeOptions(connectOptions)),
      )
    }
    const pool = new Pool(connectOptions, { max: 1, acquireTimeout: 0 }, open)
    const held = await pool.acquire()
    const waiters = [pool.acquire(), pool.acquire(), pool.acquire()].map((p) => p.catch((e) => e))
    await tick()
    await sessionOf(held).close()
    pool.release(held)
    const results = await Promise.all(waiters)
    expect(results.map((e) => (e as Error).message)).toEqual([
      'open 2 failed',
      'open 3 failed',
      'open 4 failed',
    ])
    expect(pool.stats).toMatchObject({ size: 0, waiting: 0 })
    await pool.close()
  })

  it('close() waits for connections being opened', async () => {
    let session: Session | undefined
    const open = async () => {
      await new Promise((r) => setTimeout(r, 20))
      const s = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex')])
      session = await Session.open(s.transport, normalizeOptions(connectOptions))
      return Connection.fromSession(session)
    }
    const pool = new Pool(connectOptions, {}, open)
    const pending = pool.acquire().catch((e) => e)
    await tick()
    await pool.close()
    expect(session?.state).toBe('closed')
    expect(await pending).toBeInstanceOf(Db2Error)
  })

  it('checks its options', () => {
    expect(() => createPool(connectOptions, { max: 0 })).toThrow(/max/)
    expect(() => createPool(connectOptions, { min: 3, max: 2 })).toThrow(/min/)
    expect(() => createPool(connectOptions, { idleTimeout: -1 })).toThrow(/idleTimeout/)
    expect(() => createPool(connectOptions, null as never)).toThrow(TypeError)
  })
})
