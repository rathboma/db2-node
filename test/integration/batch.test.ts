import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2BatchError, connect } from '../../src'
import type { Connection } from '../../src'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// Batch execution and server message text against a real Db2 (#61, #63).

async function open(serverMessages = false): Promise<Connection> {
  const s = getDb2Server('default')
  return connect({
    host: s.host,
    port: s.port,
    database: s.database,
    user: s.user,
    password: s.password,
    trace: false,
    serverMessages,
  })
}

describeWithProfile('default')('batch execution', () => {
  let conn: Connection
  let schema: string
  const table = () => `${schema}.ROWS`

  beforeAll(async () => {
    conn = await open()
    schema = suiteSchemaName('batch')
    await conn.execute(`CREATE SCHEMA ${schema}`)
    await conn.execute(
      `CREATE TABLE ${table()} (ID INTEGER NOT NULL PRIMARY KEY, NAME VARCHAR(40))`,
    )
  })

  afterAll(async () => {
    if (!conn) return
    await conn.execute(`DROP TABLE ${table()}`).catch(() => {})
    await conn.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await conn.close()
  })

  it('inserts 10k rows much faster than one by one', async () => {
    const rows = Array.from({ length: 10000 }, (_, i) => [i + 1, `name ${i + 1}`])
    let started = performance.now()
    const result = await conn.executeBatch(`INSERT INTO ${table()} VALUES (?, ?)`, rows)
    const batchMs = performance.now() - started
    expect(result.rowCount).toBe(10000)
    expect(result.rowCounts.every((n) => n === 1)).toBe(true)
    const count = await conn.query(`SELECT COUNT(*) AS N FROM ${table()}`)
    expect(count.rows).toEqual([{ N: 10000 }])

    const stmt = await conn.prepare(`INSERT INTO ${table()} VALUES (?, ?)`)
    started = performance.now()
    for (let i = 0; i < 500; i++) await stmt.execute([20001 + i, 'single'])
    const singleMs = ((performance.now() - started) / 500) * 10000
    await stmt.close()
    console.log(`10k rows: batch ${batchMs.toFixed(0)} ms, one by one ~${singleMs.toFixed(0)} ms`)
    expect(batchMs * 3).toBeLessThan(singleMs)
  }, 120_000)

  it('reports failed rows and keeps the others', async () => {
    await conn.execute(`DELETE FROM ${table()}`)
    const err = await conn
      .executeBatch(`INSERT INTO ${table()} VALUES (?, ?)`, [
        [1, 'a'],
        [1, 'duplicate'],
        [2, 'b'],
      ])
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Db2BatchError)
    const batch = err as Db2BatchError
    expect(batch.rowCounts).toEqual([1, undefined, 1])
    expect(batch.errors.map((e) => [e.index, e.error.sqlcode])).toEqual([[1, -803]])
    const ids = await conn.query(`SELECT ID FROM ${table()} ORDER BY ID`)
    expect(ids.rows).toEqual([{ ID: 1 }, { ID: 2 }])
  })

  it('rolls a batch back with its transaction', async () => {
    await conn.execute(`DELETE FROM ${table()}`)
    await conn
      .transaction(async (tx) => {
        await tx.executeBatch(`INSERT INTO ${table()} VALUES (?, ?)`, [
          [1, 'a'],
          [2, 'b'],
        ])
        throw new Error('roll back')
      })
      .catch(() => {})
    expect((await conn.query(`SELECT COUNT(*) AS N FROM ${table()}`)).rows).toEqual([{ N: 0 }])
  })

  it('gives the server message text when asked to', async () => {
    const plain = await conn.query('SELEC 1 FROM SYSIBM.SYSDUMMY1').catch((e: unknown) => e)
    expect((plain as Error).message).toMatch(/^SQL0104N SQLCODE=-104/)
    const verbose = await open(true)
    try {
      const err = await verbose.query('SELEC 1 FROM SYSIBM.SYSDUMMY1').catch((e: unknown) => e)
      expect((err as Error).message).toMatch(/^SQL0104N\s+An unexpected token "SELEC"/)
      expect(err).toMatchObject({ sqlcode: -104, sqlstate: '42601' })
      const missing = await verbose
        .execute('DROP TABLE DB2NODE.NO_SUCH_TABLE')
        .catch((e: unknown) => e)
      expect((missing as Error).message).toMatch(
        /^SQL0204N\s+"DB2NODE.NO_SUCH_TABLE" is an undefined name/,
      )
      // The connection still works after the lookups.
      expect((await verbose.query('VALUES 1')).rows).toEqual([{ '1': 1 }])
    } finally {
      await verbose.close()
    }
  })
})
