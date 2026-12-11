import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2SqlError, connect } from '../../src'
import type { Connection } from '../../src'
import { sessionOf } from '../../src/client/connection'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// Stored procedures against a real Db2: OUT and INOUT parameters, result
// sets, errors and autocommit (#60). Uses the seed procedures in
// test/integration/seed/03-procedures.sql.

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

describeWithProfile('default')('stored procedures', () => {
  let conn: Connection
  let schema: string
  const inUse = () => sessionOf(conn).sections.inUse

  beforeAll(async () => {
    conn = await open()
    schema = suiteSchemaName('call')
    await conn.execute(`CREATE SCHEMA ${schema}`)
    await conn.execute(`CREATE TABLE ${schema}.LOG (ID INTEGER NOT NULL, NOTE VARCHAR(20))`)
    await conn.execute(
      `CREATE PROCEDURE ${schema}.P_LOG (IN P_ID INTEGER) LANGUAGE SQL
       BEGIN INSERT INTO ${schema}.LOG VALUES (P_ID, 'called'); END`,
    )
    await conn.execute(
      `CREATE PROCEDURE ${schema}.P_MANY (IN P_N INTEGER, OUT P_COUNT INTEGER)
       LANGUAGE SQL DYNAMIC RESULT SETS 1
       BEGIN
         DECLARE C1 CURSOR WITH RETURN TO CALLER FOR
           WITH T(N) AS (VALUES 1 UNION ALL SELECT N + 1 FROM T WHERE N < P_N)
           SELECT N, 'row ' || VARCHAR(N) AS LABEL FROM T;
         SET P_COUNT = P_N;
         OPEN C1;
       END`,
    )
  })

  afterAll(async () => {
    if (!conn) return
    await conn.execute(`DROP PROCEDURE ${schema}.P_MANY`).catch(() => {})
    await conn.execute(`DROP PROCEDURE ${schema}.P_LOG`).catch(() => {})
    await conn.execute(`DROP TABLE ${schema}.LOG`).catch(() => {})
    await conn.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await conn.close()
  })

  it('returns OUT and INOUT values by parameter name', async () => {
    const r = await conn.call('CALL DB2NODE.P_PARAMS(?, ?, ?)', [21, null, 'x'])
    expect(r.outParameters).toEqual({ P_OUT: 42, P_INOUT: 'got:x' })
    expect(r.resultSets).toEqual([])
    const nulls = await conn.call('CALL DB2NODE.P_PARAMS(?, ?, ?)', [1, undefined, null])
    expect(nulls.outParameters).toEqual({ P_OUT: 2, P_INOUT: 'got:null' })
    expect(inUse()).toBe(0)
  })

  it('reads every result set, and query() gives the first as rows', async () => {
    const r = await conn.call('CALL DB2NODE.P_TWO_RESULT_SETS(?)', [2])
    expect(r.resultSets).toHaveLength(2)
    expect(r.resultSets[0]!.columns.map((c) => c.name)).toEqual(['ID', 'C_VARCHAR'])
    expect(r.resultSets[0]!.rows.map((row) => (row as Record<string, unknown>).ID)).toEqual([1, 2])
    expect(r.resultSets[1]!.rows.map((row) => (row as Record<string, unknown>).LABEL)).toEqual([
      'small',
      'large',
      'null',
    ])
    const q = await conn.query('CALL DB2NODE.P_TWO_RESULT_SETS(?)', [3], { rowMode: 'array' })
    expect(q.rows.map((row) => (row as unknown[])[0])).toEqual([1, 2, 3])
    expect(q.resultSets).toHaveLength(2)
    expect(q.resultSets![1]!.rows).toHaveLength(3)
    expect(inUse()).toBe(0)
  })

  it('reads a result set over many query blocks, with OUT values', async () => {
    const r = await conn.call(`CALL ${schema}.P_MANY(?, ?)`, [20000, null], { blockSize: 4096 })
    expect(r.outParameters).toEqual({ P_COUNT: 20000 })
    const rows = r.resultSets[0]!.rows
    expect(rows).toHaveLength(20000)
    expect(rows[19999]).toEqual({ N: 20000, LABEL: 'row 20000' })
    // The connection is still usable afterwards.
    expect((await conn.query('VALUES 1')).rows).toEqual([{ '1': 1 }])
  })

  it('runs procedures without parameters, through execute and query', async () => {
    const e = await conn.execute('CALL DB2NODE.P_NO_PARAMS()')
    expect(e.warnings).toEqual([])
    const q = await conn.query('CALL DB2NODE.P_NO_PARAMS()')
    expect(q.rows).toEqual([])
    expect(q.resultSets).toEqual([])
  })

  it('execute() returns OUT values and skips result sets', async () => {
    const e = await conn.execute('CALL DB2NODE.P_PARAMS(?, ?, ?)', [5, null, 'y'])
    expect(e).toMatchObject({ outParameters: { P_OUT: 10, P_INOUT: 'got:y' } })
    const sets = await conn.execute('CALL DB2NODE.P_TWO_RESULT_SETS(?)', [3])
    expect(sets).toMatchObject({ resultSets: [] })
    expect((await conn.query('VALUES 2')).rows).toEqual([{ '1': 2 }])
  })

  it('reports a SIGNAL from the procedure as Db2SqlError', async () => {
    const err = await conn
      .call('CALL DB2NODE.P_RAISE(?, ?)', ['75001', 'custom failure'])
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({ sqlstate: '75001', sqlcode: -438 })
    expect((err as Db2SqlError).tokens.join(' ')).toContain('custom failure')
    const missing = await conn.call('CALL DB2NODE.NO_SUCH_PROC()').catch((e: unknown) => e)
    expect(missing).toMatchObject({ sqlcode: -440 })
    expect(inUse()).toBe(0)
  })

  it('commits under autocommit, and stays in a transaction otherwise', async () => {
    await conn.call(`CALL ${schema}.P_LOG(?)`, [1])
    const other = await open()
    try {
      const seen = await other.query(`SELECT ID FROM ${schema}.LOG WITH UR`)
      expect(seen.rows).toEqual([{ ID: 1 }])
      await conn
        .transaction(async (tx) => {
          await tx.call(`CALL ${schema}.P_LOG(?)`, [2])
          throw new Error('roll back')
        })
        .catch(() => {})
      const after = await other.query(`SELECT ID FROM ${schema}.LOG`)
      expect(after.rows).toEqual([{ ID: 1 }])
    } finally {
      await other.close()
    }
  })

  it('runs a prepared CALL many times', async () => {
    const stmt = await conn.prepare('CALL DB2NODE.P_PARAMS(?, ?, ?)')
    try {
      expect(stmt.isCall).toBe(true)
      expect(stmt.parameters.map((p) => p.parameterMode)).toEqual([1, 4, 2])
      for (const n of [1, 2, 3]) {
        const r = await stmt.call([n, null, String(n)])
        expect(r.outParameters).toEqual({ P_OUT: n * 2, P_INOUT: `got:${n}` })
      }
    } finally {
      await stmt.close()
    }
  })
})
