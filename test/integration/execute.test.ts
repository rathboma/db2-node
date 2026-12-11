import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2SqlError, connect } from '../../src'
import type { Connection } from '../../src'
import { sessionOf } from '../../src/client/connection'
import { rollback } from '../../src/statement'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// EXCSQLIMM against a real Db2: DDL and DML, row counts, autocommit, SQL
// errors and section reuse (#54, #55, #62).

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

async function sqlError(promise: Promise<unknown>): Promise<Db2SqlError> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(Db2SqlError)
  return err as Db2SqlError
}

describeWithProfile('default')('execute (EXCSQLIMM)', () => {
  let conn: Connection
  let schema: string
  const table = () => `${schema}.PEOPLE`

  beforeAll(async () => {
    conn = await open()
    schema = suiteSchemaName('exec')
    await conn.execute(`CREATE SCHEMA ${schema}`)
    await conn.execute(
      `CREATE TABLE ${table()} (ID INTEGER NOT NULL PRIMARY KEY, NAME VARCHAR(40) NOT NULL)`,
    )
  })

  afterAll(async () => {
    if (!conn) return
    await conn.execute(`DROP TABLE ${table()}`).catch(() => {})
    await conn.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await conn.close()
  })

  it('returns row counts for INSERT, UPDATE and DELETE, and 0 for DDL', async () => {
    const t = table()
    expect(
      await conn.execute(`INSERT INTO ${t} VALUES (1, 'one'), (2, 'two'), (3, 'three')`),
    ).toEqual({
      rowCount: 3,
      warnings: [],
    })
    expect((await conn.execute(`UPDATE ${t} SET NAME = NAME || '!' WHERE ID >= 2`)).rowCount).toBe(
      2,
    )
    expect((await conn.execute(`UPDATE ${t} SET NAME = 'x' WHERE 1 = 0`)).rowCount).toBe(0)
    expect((await conn.execute(`DELETE FROM ${t} WHERE ID = 3`)).rowCount).toBe(1)
    expect((await conn.execute(`CREATE INDEX ${schema}.PEOPLE_NAME ON ${t} (NAME)`)).rowCount).toBe(
      0,
    )
    await conn.execute(`DELETE FROM ${t}`)
  })

  it('sends statement text as UTF-8', async () => {
    const t = table()
    await conn.execute(`INSERT INTO ${t} VALUES (10, 'é 漢字 🙂')`)
    expect((await conn.execute(`DELETE FROM ${t} WHERE NAME = 'é 漢字 🙂'`)).rowCount).toBe(1)
  })

  it('commits each statement, so another connection sees it', async () => {
    const t = table()
    await conn.execute(`INSERT INTO ${t} VALUES (20, 'committed')`)
    const other = await open()
    try {
      expect((await other.execute(`DELETE FROM ${t} WHERE ID = 20`)).rowCount).toBe(1)
    } finally {
      await other.close()
    }
  })

  it('rolls back with autocommit off', async () => {
    const t = table()
    const session = sessionOf(conn)
    session.autocommit = false
    try {
      await conn.execute(`INSERT INTO ${t} VALUES (30, 'rolled back')`)
      await rollback(session)
    } finally {
      session.autocommit = true
    }
    expect((await conn.execute(`DELETE FROM ${t} WHERE ID = 30`)).rowCount).toBe(0)
  })

  it('throws typed SQL errors and keeps the connection usable', async () => {
    const t = table()
    const syntax = await sqlError(conn.execute('SELEC 1 FROM SYSIBM.SYSDUMMY1'))
    expect(syntax).toMatchObject({ code: 'SYNTAX_ERROR', sqlcode: -104, sqlstate: '42601' })
    expect(syntax.message).toMatch(/^SQL0104N /)

    const missing = await sqlError(conn.execute(`DELETE FROM ${schema}.NO_SUCH_TABLE`))
    expect(missing).toMatchObject({ code: 'UNDEFINED_OBJECT', sqlcode: -204, sqlstate: '42704' })
    expect(missing.tokens).toEqual([`${schema}.NO_SUCH_TABLE`])

    await conn.execute(`INSERT INTO ${t} VALUES (40, 'first')`)
    const duplicate = await sqlError(conn.execute(`INSERT INTO ${t} VALUES (40, 'again')`))
    expect(duplicate).toMatchObject({ code: 'DUPLICATE_KEY', sqlcode: -803, sqlstate: '23505' })

    const notNull = await sqlError(conn.execute(`INSERT INTO ${t} VALUES (41, NULL)`))
    expect(notNull).toMatchObject({ code: 'CONSTRAINT_VIOLATION', sqlcode: -407 })

    const exists = await sqlError(conn.execute(`CREATE TABLE ${t} (ID INTEGER)`))
    expect(exists).toMatchObject({ code: 'DUPLICATE_OBJECT', sqlcode: -601 })

    expect((await conn.execute(`DELETE FROM ${t} WHERE ID = 40`)).rowCount).toBe(1)
    expect(conn.closed).toBe(false)
  })

  it('runs 1,000 statements without using up sections', async () => {
    const t = table()
    for (let i = 0; i < 1000; i++) {
      await conn.execute(`INSERT INTO ${t} VALUES (${1000 + i}, 'row ${i}')`)
    }
    expect(sessionOf(conn).sections.inUse).toBe(0)
    expect((await conn.execute(`DELETE FROM ${t} WHERE ID >= 1000`)).rowCount).toBe(1000)
  }, 120_000)
})
