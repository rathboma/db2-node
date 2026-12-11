import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2Error, Db2SqlError, connect } from '../../src'
import type { ConnectOptions, Connection } from '../../src'
import { sessionOf } from '../../src/client/connection'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// Queries against a real Db2: prepare/describe, one-round-trip SELECT,
// cursors over many blocks, early close, parameters and statement reuse,
// errors while opening and fetching (#56, #57, #58, #59).

async function open(extra: Partial<ConnectOptions> = {}): Promise<Connection> {
  const s = getDb2Server('default')
  return connect({
    host: s.host,
    port: s.port,
    database: s.database,
    user: s.user,
    password: s.password,
    trace: false,
    ...extra,
  })
}

/** Rows 1..n from a recursive common table expression. */
const numbers = (n: number) =>
  `WITH T(N) AS (VALUES 1 UNION ALL SELECT N + 1 FROM T WHERE N < ${n}) SELECT N FROM T`

describeWithProfile('default')('queries and cursors', () => {
  let conn: Connection
  let schema: string
  const table = () => `${schema}.ITEMS`
  const inUse = () => sessionOf(conn).sections.inUse

  beforeAll(async () => {
    conn = await open()
    schema = suiteSchemaName('query')
    await conn.execute(`CREATE SCHEMA ${schema}`)
    await conn.execute(
      `CREATE TABLE ${table()} (ID INTEGER NOT NULL PRIMARY KEY, NAME VARCHAR(40), PRICE DECIMAL(9, 2))`,
    )
  })

  afterAll(async () => {
    if (!conn) return
    await conn.execute(`DROP TABLE ${table()}`).catch(() => {})
    await conn.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await conn.close()
  })

  it('runs VALUES and SELECT and describes the columns', async () => {
    const one = await conn.query('VALUES 1')
    expect(one.rows).toEqual([{ '1': 1 }])
    expect(one.rowCount).toBe(1)
    const r = await conn.query(
      "SELECT 42 AS ANSWER, CAST('hi' AS VARCHAR(10)) AS GREETING FROM SYSIBM.SYSDUMMY1",
    )
    expect(r.rows).toEqual([{ ANSWER: 42, GREETING: 'hi' }])
    expect(r.columns.map((c) => [c.name, c.typeName])).toEqual([
      ['ANSWER', 'INTEGER'],
      ['GREETING', 'VARCHAR'],
    ])
    expect(r.columns[1]).toMatchObject({ length: 10, nullable: false })
    const arrays = await conn.query('VALUES (1, 2)', [], { rowMode: 'array' })
    expect(arrays.rows).toEqual([[1, 2]])
    expect(inUse()).toBe(0)
  })

  it('sends a simple SELECT in one round trip', async () => {
    const sends: string[] = []
    const traced = await open({
      trace: (line) => void (line.includes('>> send') && sends.push(line)),
    })
    try {
      sends.length = 0
      await traced.query('SELECT TABNAME FROM SYSCAT.TABLES FETCH FIRST 3 ROWS ONLY')
      expect(sends).toHaveLength(1)
    } finally {
      await traced.close()
    }
  })

  it('runs parameterised statements and reuses a prepared statement', async () => {
    const t = table()
    const insert = await conn.prepare(`INSERT INTO ${t} VALUES (?, ?, ?)`)
    try {
      expect(insert.isQuery).toBe(false)
      expect(insert.parameters.map((p) => p.typeName)).toEqual(['INTEGER', 'VARCHAR', 'DECIMAL'])
      for (const [id, name, price] of [
        [1, 'apple', '1.25'],
        [2, 'pear', '0.80'],
        [3, null, '12.00'],
      ]) {
        expect((await insert.execute([id, name, price])).rowCount).toBe(1)
      }
    } finally {
      await insert.close()
    }
    const cheap = await conn.query(`SELECT ID, NAME, PRICE FROM ${t} WHERE PRICE < ? ORDER BY ID`, [
      '5',
    ])
    expect(cheap.rows).toEqual([
      { ID: 1, NAME: 'apple', PRICE: '1.25' },
      { ID: 2, NAME: 'pear', PRICE: '0.80' },
    ])
    const byId = await conn.prepare(`SELECT NAME FROM ${t} WHERE ID = ?`)
    try {
      const names = []
      for (const id of [3, 1, 99]) {
        const cursor = await byId.open([id])
        for await (const row of cursor) names.push(row)
      }
      expect(names).toEqual([{ NAME: null }, { NAME: 'apple' }])
    } finally {
      await byId.close()
    }
    expect(
      (await conn.execute(`UPDATE ${t} SET NAME = ? WHERE ID = ?`, ['plum', 3])).rowCount,
    ).toBe(1)
    expect(inUse()).toBe(0)
  })

  it('runs a statement without rows through query()', async () => {
    const t = table()
    const r = await conn.query(`INSERT INTO ${t} VALUES (10, 'once', 1)`)
    expect(r).toMatchObject({ rows: [], columns: [], rowCount: 1 })
    const count = await conn.query(`SELECT COUNT(*) AS N FROM ${t} WHERE ID = 10`)
    expect(count.rows).toEqual([{ N: 1 }])
  })

  it('reads many rows across small query blocks', async () => {
    const big = await conn.query(numbers(5000))
    const small = await conn.query(numbers(5000), [], { blockSize: 512 })
    expect(small.rows).toHaveLength(5000)
    expect(small.rows).toEqual(big.rows)
    expect(small.rows.at(-1)).toEqual({ N: 5000 })
  })

  it('reads 1,000,000 rows a block at a time', async () => {
    let sends = 0
    const traced = await open({ trace: (line) => void (line.includes('>> send') && sends++) })
    let count = 0
    let sum = 0
    let mostBuffered = 0
    try {
      const stmt = await traced.prepare(numbers(1_000_000))
      sends = 0
      const cursor = await stmt.open([], { blockSize: 64 * 1024 })
      for (;;) {
        const block = await cursor.nextRows()
        if (block.length === 0) break
        mostBuffered = Math.max(mostBuffered, block.length)
        count += block.length
        for (const row of block) sum += (row as { N: number }).N
      }
      await stmt.close()
    } finally {
      await traced.close()
    }
    expect(count).toBe(1_000_000)
    expect(sum).toBe(500_000_500_000)
    // A 64 KiB block holds a few thousand of these rows: never the whole result.
    expect(mostBuffered).toBeLessThan(20_000)
    expect(sends).toBeGreaterThan(50)
  }, 180_000)

  it('closes a cursor early and keeps the connection usable', async () => {
    const stmt = await conn.prepare(numbers(100_000))
    try {
      const cursor = await stmt.open([], { blockSize: 1024 })
      for await (const row of cursor) {
        expect(row).toEqual({ N: 1 })
        break
      }
      expect(cursor.done).toBe(true)
      const again = await stmt.open([], { blockSize: 1024 })
      expect(await again.next()).toEqual({ N: 1 })
      await again.close()
    } finally {
      await stmt.close()
    }
    expect(inUse()).toBe(0)
    expect((await conn.query('VALUES 7')).rows).toEqual([{ '1': 7 }])
  })

  it('keeps a cursor open across autocommit statements', async () => {
    const t = table()
    const stmt = await conn.prepare(numbers(2000))
    try {
      const cursor = await stmt.open([], { blockSize: 512 })
      expect(await cursor.next()).toEqual({ N: 1 })
      await conn.execute(`INSERT INTO ${t} VALUES (20, 'between', 2)`)
      let last = 1
      for await (const row of cursor) last = (row as { N: number }).N
      expect(last).toBe(2000)
    } finally {
      await stmt.close()
    }
  })

  it('reports errors from prepare, open and fetch', async () => {
    const syntax = await conn.query('SELEC 1 FROM SYSIBM.SYSDUMMY1').catch((e: unknown) => e)
    expect(syntax).toBeInstanceOf(Db2SqlError)
    expect(syntax).toMatchObject({ sqlcode: -104 })
    const missing = await conn.query(`SELECT * FROM ${schema}.NOPE`).catch((e: unknown) => e)
    expect(missing).toMatchObject({ code: 'UNDEFINED_OBJECT', sqlcode: -204 })
    const divide = await conn
      .query(`SELECT 10 / (N - 300) FROM (${numbers(1000)}) AS X`, [], { blockSize: 512 })
      .catch((e: unknown) => e)
    expect(divide).toMatchObject({ name: 'Db2SqlError', sqlcode: -801 })
    const params = await conn.query('VALUES ?', [1, 2]).catch((e: unknown) => e)
    expect(params).toBeInstanceOf(Error)
    expect(inUse()).toBe(0)
    expect((await conn.query('VALUES 8')).rows).toEqual([{ '1': 8 }])
  })

  it('closes the cursor when the first block holds an error', async () => {
    const first = await conn
      .query(`SELECT 10 / (N - 1) AS Q FROM (${numbers(10)}) AS X`)
      .catch((e: unknown) => e)
    expect(first).toMatchObject({ name: 'Db2SqlError', sqlcode: -801 })
    expect(inUse()).toBe(0)
    // The released section is reused at once: no cursor may still be open in it.
    expect((await conn.query(numbers(3))).rows).toHaveLength(3)
  })

  it('reopens a statement whose rows were all read in one block', async () => {
    const stmt = await conn.prepare(numbers(3))
    try {
      const a = await stmt.open()
      expect(await a.nextRows()).toHaveLength(3)
      const b = await stmt.open()
      expect(await b.nextRows()).toHaveLength(3)
      expect(await b.nextRows()).toEqual([])
    } finally {
      await stmt.close()
    }
    expect(inUse()).toBe(0)
  })

  it('accepts options without values', async () => {
    expect((await conn.query('VALUES (1, 2)', { rowMode: 'array' })).rows).toEqual([[1, 2]])
  })

  it('gives sections back over many queries', async () => {
    for (let i = 0; i < 300; i++)
      await conn.query('SELECT CAST(? AS INTEGER) FROM SYSIBM.SYSDUMMY1', [i])
    expect(inUse()).toBe(0)
  })

  it('refuses a second cursor on one statement while the first is open', async () => {
    const stmt = await conn.prepare(numbers(10))
    try {
      await stmt.open([], { blockSize: 512 })
      await expect(stmt.open()).rejects.toBeInstanceOf(Db2Error)
    } finally {
      await stmt.close()
    }
    expect(inUse()).toBe(0)
  })
})
