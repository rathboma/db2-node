import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2Error, connect, createPool } from '../../src'
import type { ConnectOptions, Connection, Pool } from '../../src'
import { sessionOf } from '../../src/client/connection'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// The connection pool against a real Db2 (#69): reuse, reset on release, and
// recovery when the server drops every pooled connection under load.

function target(extra: Partial<ConnectOptions> = {}): ConnectOptions {
  const s = getDb2Server('default')
  return {
    host: s.host,
    port: s.port,
    database: s.database,
    user: s.user,
    password: s.password,
    trace: false,
    ...extra,
  }
}

describeWithProfile('default')('connection pool', () => {
  let admin: Connection
  let schema: string
  const table = () => `${schema}.HITS`
  const pools: Pool[] = []
  const pool = (extra: Partial<ConnectOptions>, options: Parameters<typeof createPool>[1]) => {
    const p = createPool(target(extra), options)
    pools.push(p)
    return p
  }
  const count = async (where = '1 = 1') =>
    (await admin.execute(`UPDATE ${table()} SET ID = ID WHERE ${where}`)).rowCount

  beforeAll(async () => {
    admin = await connect(target())
    schema = suiteSchemaName('pool')
    await admin.execute(`CREATE SCHEMA ${schema}`)
    await admin.execute(`CREATE TABLE ${table()} (ID INTEGER, WHO VARCHAR(20))`)
  })

  afterAll(async () => {
    await Promise.all(pools.map((p) => p.close()))
    if (!admin) return
    await admin.execute(`DROP TABLE ${table()}`).catch(() => {})
    await admin.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await admin.close()
  })

  it('shares at most max connections between many callers', async () => {
    const p = pool({}, { max: 2 })
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        p.execute(`INSERT INTO ${table()} VALUES (${i}, 'share')`),
      ),
    )
    expect(results.every((r) => r.rowCount === 1)).toBe(true)
    expect(p.stats).toMatchObject({ size: 2, leased: 0, waiting: 0 })
    expect(await count(`WHO = 'share'`)).toBe(10)
  })

  it('rolls back and resets a connection on release', async () => {
    const p = pool({}, { max: 1 })
    const first = await p.acquire()
    await first.setAutocommit(false)
    first.isolation = 'UR'
    await first.execute(`INSERT INTO ${table()} VALUES (100, 'left open')`)
    p.release(first)
    await expect(first.execute('DELETE FROM X')).rejects.toThrow(/released/)
    const again = await p.acquire()
    expect(again.autocommit).toBe(true)
    expect(again.isolation).toBe('CS')
    p.release(again)
    expect(await count(`WHO = 'left open'`)).toBe(0)
    await p.transaction((tx) => tx.execute(`INSERT INTO ${table()} VALUES (101, 'pool tx')`))
    expect(await count(`WHO = 'pool tx'`)).toBe(1)
  })

  it('closes prepared statements and cursors a caller left open', async () => {
    const p = pool({}, { max: 1 })
    const first = await p.acquire()
    const stmt = await first.prepare(`INSERT INTO ${table()} VALUES (?, 'prepared')`)
    const cursor = await first.prepare(`SELECT ID FROM ${table()}`)
    await cursor.open([])
    p.release(first)
    const next = await p.acquire()
    expect(sessionOf(next).sections.inUse).toBe(0)
    expect(sessionOf(next).openStatements.size).toBe(0)
    await expect(stmt.execute([1])).rejects.toThrow(/closed/)
    expect((await next.query(`SELECT COUNT(*) AS N FROM ${table()}`)).rows).toHaveLength(1)
    p.release(next)
  })

  it('closes a connection whose schema cannot be put back, and opens another', async () => {
    const p = pool({}, { max: 1 })
    const first = await p.acquire()
    await first.setSchema(schema)
    const closed = new Promise((resolve) => first.onClose(resolve))
    p.release(first)
    const next = await p.acquire()
    await closed
    // The new connection uses the default schema: the unqualified name is not found.
    await expect(next.execute(`INSERT INTO HITS VALUES (1, 'x')`)).rejects.toMatchObject({
      sqlcode: -204,
    })
    p.release(next)
  })

  it('times out waiting for a connection', async () => {
    const p = pool({}, { max: 1, acquireTimeout: 200 })
    const held = await p.acquire()
    await expect(p.acquire()).rejects.toThrow(/no connection was free within 200 ms/)
    p.release(held)
    await p.close()
    await expect(p.acquire()).rejects.toThrow(Db2Error)
  })

  it('keeps serving when the server drops every pooled connection under load', async () => {
    const tag = `pool-${Date.now().toString(36)}`
    const p = pool({ clientInfo: { application: tag } }, { max: 4, validateAfter: 0 })
    const force =
      'BEGIN FOR r AS SELECT APPLICATION_HANDLE AS H FROM TABLE(MON_GET_CONNECTION(NULL, -1)) ' +
      `WHERE CLIENT_APPLNAME = '${tag}' DO ` +
      "CALL SYSPROC.ADMIN_CMD('FORCE APPLICATION (' || VARCHAR(r.H) || ')'); END FOR; END"
    let stop = false
    let ok = 0
    const failures: unknown[] = []
    const worker = async (w: number) => {
      while (!stop) {
        try {
          await p.execute(`INSERT INTO ${table()} VALUES (${w}, '${tag}')`)
          ok++
        } catch (err) {
          failures.push(err)
        }
      }
    }
    const workers = Array.from({ length: 8 }, (_, w) => worker(w))
    for (let round = 0; round < 3; round++) {
      await new Promise((r) => setTimeout(r, 700))
      await admin.execute(force)
    }
    await new Promise((r) => setTimeout(r, 1500))
    const before = ok
    await new Promise((r) => setTimeout(r, 1000))
    stop = true
    await Promise.all(workers)
    // Statements caught mid-flight by a force fail; everything else goes through.
    expect(failures.every((e) => e instanceof Db2Error)).toBe(true)
    expect(ok).toBeGreaterThan(before)
    expect(await p.execute(`INSERT INTO ${table()} VALUES (0, '${tag}')`)).toMatchObject({
      rowCount: 1,
    })
    expect(p.stats.size).toBeLessThanOrEqual(4)
    console.log(`pool under load: ${ok} ok, ${failures.length} failed during forces`)
  }, 30_000)
})
