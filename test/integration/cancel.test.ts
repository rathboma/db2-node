import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2SqlError, connect } from '../../src'
import type { Connection } from '../../src'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// Cancelling statements with INTRDBRQS against a real Db2 (#68). A row lock
// held by another connection makes a statement wait for as long as needed.

async function open(): Promise<Connection> {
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

describeWithProfile('default')('cancellation', () => {
  let holder: Connection
  let conn: Connection
  let schema: string
  const table = () => `${schema}.LOCKED`
  /** A statement that waits on the row `holder` keeps locked. */
  const blocked = () => `UPDATE ${table()} SET N = N + 1 WHERE ID = 1`

  beforeAll(async () => {
    holder = await open()
    conn = await open()
    schema = suiteSchemaName('cancel')
    await holder.execute(`CREATE SCHEMA ${schema}`)
    await holder.execute(`CREATE TABLE ${table()} (ID INTEGER NOT NULL PRIMARY KEY, N INTEGER)`)
    await holder.execute(`INSERT INTO ${table()} VALUES (1, 0), (2, 0)`)
    // Wait for locks forever, so only a cancel can end the statement.
    await conn.execute('SET CURRENT LOCK TIMEOUT WAIT')
    await holder.setAutocommit(false)
    await holder.execute(`UPDATE ${table()} SET N = 100 WHERE ID = 1`)
  })

  afterAll(async () => {
    if (!holder) return
    await holder.rollback().catch(() => {})
    await holder.setAutocommit(true).catch(() => {})
    await holder.execute(`DROP TABLE ${table()}`).catch(() => {})
    await holder.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await holder.close()
    await conn?.close()
  })

  async function cancelled(promise: Promise<unknown>): Promise<Db2SqlError> {
    const err = await promise.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({ code: 'CANCELLED', sqlcode: -952, sqlstate: '57014' })
    return err as Db2SqlError
  }

  it('cancels the running statement with cancel() and keeps the connection', async () => {
    expect(conn.cancel()).toBe(false)
    const running = conn.execute(blocked())
    const queued = conn.execute(`UPDATE ${table()} SET N = N + 1 WHERE ID = 2`)
    await new Promise((r) => setTimeout(r, 500))
    expect(conn.cancel()).toBe(true)
    await cancelled(running)
    expect(await queued).toMatchObject({ rowCount: 1 })
    expect(conn.closed).toBe(false)
  })

  it('cancels after a timeout', async () => {
    const started = Date.now()
    await cancelled(conn.execute(blocked(), { timeout: 300 }))
    expect(Date.now() - started).toBeLessThan(5000)
    expect((await conn.execute(`UPDATE ${table()} SET N = N WHERE ID = 2`)).rowCount).toBe(1)
  })

  it('cancels when the signal aborts, inside a transaction too', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 300)
    const err = await conn
      .transaction(async (tx) => {
        await tx.execute(`UPDATE ${table()} SET N = 7 WHERE ID = 2`)
        await tx.execute(blocked(), { signal: controller.signal })
      })
      .catch((e) => e)
    expect(err).toMatchObject({ code: 'CANCELLED' })
    expect(
      (await conn.execute(`UPDATE ${table()} SET N = N WHERE ID = 2 AND N = 7`)).rowCount,
    ).toBe(0)
    expect(conn.closed).toBe(false)
  })
})
