import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2Error, Db2SqlError, connect } from '../../src'
import type { ConnectOptions, Connection } from '../../src'
import { sessionOf } from '../../src/client/connection'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// The public client API against a real Db2: streams, cursors and type
// mapping per connection and per query (#71, #72, #73).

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

describeWithProfile('default')('client API', () => {
  let conn: Connection
  let schema: string
  const table = () => `${schema}.API_ITEMS`
  const inUse = () => sessionOf(conn).sections.inUse

  beforeAll(async () => {
    conn = await open()
    schema = suiteSchemaName('api')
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

  it('streams every row of a large query with for await', async () => {
    const stream = conn.stream(numbers(5000), { blockSize: 4096 })
    let count = 0
    let last = 0
    for await (const row of stream) {
      count++
      last = row.N as number
    }
    expect(count).toBe(5000)
    expect(last).toBe(5000)
    expect(stream.columns?.map((c) => c.name)).toEqual(['N'])
    expect(inUse()).toBe(0)
  })

  it('closes the cursor on the server when the loop is left early', async () => {
    const lines: string[] = []
    const traced = await open({ trace: (line) => void lines.push(line) })
    try {
      lines.length = 0
      for await (const row of traced.stream(numbers(100000), [], { blockSize: 4096 })) {
        if (row.N === 10) break
      }
      // The loop ends once CLSQRY has been answered.
      expect(lines.some((l) => l.includes('CLSQRY'))).toBe(true)
      expect(sessionOf(traced).sections.inUse).toBe(0)
      // The connection is still in step with the server.
      expect((await traced.query('VALUES 7')).rows).toEqual([{ '1': 7 }])
    } finally {
      await traced.close()
    }
  })

  it('streams with parameters and array rows through a pipeline', async () => {
    const seen: unknown[] = []
    await pipeline(
      conn.stream(`SELECT N, N * ? AS D FROM (${numbers(20)}) X WHERE N <= ?`, [2, 3], {
        rowMode: 'array',
      }),
      new Writable({
        objectMode: true,
        write(row, _enc, done) {
          seen.push(row)
          done()
        },
      }),
    )
    expect(seen).toEqual([
      [1, 2],
      [2, 4],
      [3, 6],
    ])
    expect(inUse()).toBe(0)
  })

  it('reports SQL errors through the stream', async () => {
    const run = async () => {
      for await (const _ of conn.stream('SELECT * FROM NO_SUCH_TABLE_XYZ')) void _
    }
    await expect(run()).rejects.toMatchObject({ name: 'Db2SqlError', sqlcode: -204 })
    expect(inUse()).toBe(0)
  })

  it('refuses to stream or open a cursor on a statement that returns no rows, without running it', async () => {
    const insert = `INSERT INTO ${table()} VALUES (?, 'x')`
    await expect(conn.cursor(insert, [1])).rejects.toThrow(Db2Error)
    await expect(conn.cursor(`DELETE FROM ${table()}`)).rejects.toThrow(/returns no rows/)
    await expect(conn.cursor('CALL NO_SUCH.PROC()')).rejects.toThrow(/use call\(\)/)
    const run = async () => {
      for await (const _ of conn.stream(insert, [2])) void _
    }
    await expect(run()).rejects.toThrow(/returns no rows/)
    expect((await conn.query(`SELECT COUNT(*) AS C FROM ${table()}`)).rows).toEqual([{ C: 0 }])
    expect(inUse()).toBe(0)
  })

  it('opens a cursor with the columns known before the first row', async () => {
    const cursor = await conn.cursor(
      "SELECT N, CAST('r' || RTRIM(CHAR(N)) AS VARCHAR(10)) AS LABEL FROM (" +
        numbers(1000) +
        ') X',
      { blockSize: 2048 },
    )
    try {
      expect(cursor.columns.map((c) => [c.name, c.typeName])).toEqual([
        ['N', 'INTEGER'],
        ['LABEL', 'VARCHAR'],
      ])
      const first = await cursor.nextRows()
      expect(first.length).toBeGreaterThan(0)
      expect(first.length).toBeLessThan(1000)
      expect(first[0]).toEqual({ N: 1, LABEL: 'r1' })
    } finally {
      await cursor.close()
    }
    expect(inUse()).toBe(0)
  })

  it('maps types per connection, with per-query options winning', async () => {
    const typed = await open({ types: { bigint: 'bigint', decimal: 'number', dates: 'date' } })
    try {
      const sql =
        "VALUES (CAST(9007199254740993 AS BIGINT), CAST(1.5 AS DECIMAL(5, 2)), DATE('2024-02-29'))"
      const [row] = (await typed.query(sql, [], { rowMode: 'array' })).rows
      expect(row).toEqual([9007199254740993n, 1.5, new Date(2024, 1, 29)])
      const [own] = (await typed.query(sql, [], { rowMode: 'array', types: { bigint: 'string' } }))
        .rows
      expect(own).toEqual(['9007199254740993', 1.5, new Date(2024, 1, 29)])
      // Prepared statements and streams follow the connection too.
      const stmt = await typed.prepare('VALUES CAST(? AS BIGINT)')
      try {
        const cursor = await stmt.open(['12'])
        expect(await cursor.next()).toEqual({ '1': 12n })
        await cursor.close()
      } finally {
        await stmt.close()
      }
      for await (const r of typed.stream('VALUES CAST(5 AS BIGINT)')) expect(r).toEqual({ '1': 5n })
    } finally {
      await typed.close()
    }
  })

  it('refuses bad type options before sending anything', async () => {
    await expect(conn.query('VALUES 1', { types: { bigint: 'long' as never } })).rejects.toThrow(
      RangeError,
    )
    await expect(conn.query('VALUES 1', { rowMode: 'rows' as never })).rejects.toThrow(RangeError)
    await expect(open({ types: { decimals: 'number' } as never })).rejects.toThrow(TypeError)
    expect(inUse()).toBe(0)
    expect(Db2SqlError).toBeDefined()
  })
})
