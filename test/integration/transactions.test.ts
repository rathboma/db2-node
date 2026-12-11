import { afterAll, beforeAll, expect, it } from 'vitest'
import { Db2Error, Db2SqlError, connect } from '../../src'
import type { ConnectOptions, Connection } from '../../src'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// Transactions, isolation levels and special registers against a real Db2
// (#65, #66, #67). Row counts stand in for queries: `UPDATE ... SET ID = ID`
// returns how many rows match without changing them.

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

describeWithProfile('default')('transactions and session settings', () => {
  let conn: Connection
  let other: Connection
  let schema: string
  const table = () => `${schema}.ACCOUNTS`
  /** Rows matching `where`, as `other` (a second connection) sees them. */
  const visible = async (where: string, c: Connection = other) =>
    (await c.execute(`UPDATE ${table()} SET ID = ID WHERE ${where}`)).rowCount

  beforeAll(async () => {
    conn = await open()
    other = await open()
    schema = suiteSchemaName('tx')
    await conn.execute(`CREATE SCHEMA ${schema}`)
    await conn.execute(
      `CREATE TABLE ${table()} (ID INTEGER NOT NULL PRIMARY KEY, NOTE VARCHAR(40))`,
    )
    await conn.execute(`CREATE TABLE ${schema}.SEEN (ID INTEGER)`)
    await conn.execute(`CREATE TABLE ${schema}.ONE (ID INTEGER)`)
    await conn.execute(`INSERT INTO ${schema}.ONE VALUES (1)`)
    await conn.execute(
      `CREATE FUNCTION ${schema}.ANSWER() RETURNS INTEGER LANGUAGE SQL DETERMINISTIC NO EXTERNAL ACTION RETURN 42`,
    )
  })

  afterAll(async () => {
    if (!conn) return
    for (const sql of [
      `DROP FUNCTION ${schema}.ANSWER`,
      `DROP TABLE ${schema}.ONE`,
      `DROP TABLE ${schema}.SEEN`,
      `DROP TABLE ${schema}.UNQUALIFIED`,
      `DROP TABLE ${table()}`,
      `DROP SCHEMA ${schema} RESTRICT`,
    ]) {
      await conn.execute(sql).catch(() => {})
    }
    await conn.close()
    await other?.close()
  })

  it('commits a transaction when the callback resolves', async () => {
    const result = await conn.transaction(async (tx) => {
      await tx.execute(`INSERT INTO ${table()} VALUES (1, 'a')`)
      await conn.execute(`INSERT INTO ${table()} VALUES (2, 'b')`)
      return 'done'
    })
    expect(result).toBe('done')
    expect(await visible('ID IN (1, 2)')).toBe(2)
  })

  it('rolls back a transaction when the callback throws', async () => {
    await expect(
      conn.transaction(async (tx) => {
        await tx.execute(`INSERT INTO ${table()} VALUES (10, 'x')`)
        throw new Error('changed my mind')
      }),
    ).rejects.toThrow('changed my mind')
    expect(await visible('ID = 10')).toBe(0)
    expect(conn.autocommit).toBe(true)
  })

  it('rolls back when a statement fails and the caller lets it throw', async () => {
    const err = await conn
      .transaction(async (tx) => {
        await tx.execute(`INSERT INTO ${table()} VALUES (11, 'x')`)
        await tx.execute(`INSERT INTO ${table()} VALUES (11, 'duplicate')`)
      })
      .catch((e) => e)
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err.code).toBe('DUPLICATE_KEY')
    expect(await visible('ID = 11')).toBe(0)
  })

  it('refuses COMMIT and ROLLBACK statements inside a transaction', async () => {
    const err = await conn
      .transaction(async (tx) => {
        await tx.execute(`INSERT INTO ${table()} VALUES (12, 'x')`)
        await tx.execute('COMMIT')
      })
      .catch((e) => e)
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({ reply: 'CMMRQSRM', sqlcode: -426, sqlstate: '2D528' })
    expect(await visible('ID = 12')).toBe(0)
    // Outside a transaction, COMMIT as SQL text works.
    await conn.setAutocommit(false)
    await conn.execute(`INSERT INTO ${table()} VALUES (13, 'x')`)
    await conn.execute('COMMIT')
    await conn.setAutocommit(true)
    expect(await visible('ID = 13')).toBe(1)
  })

  it('does not commit after the server rolled back on a lock timeout', async () => {
    await conn.execute(`INSERT INTO ${table()} VALUES (40, 'locked')`)
    await conn.setAutocommit(false)
    try {
      await conn.execute(`UPDATE ${table()} SET NOTE = 'mine' WHERE ID = 40`)
      await other.execute('SET CURRENT LOCK TIMEOUT 1')
      let timeout: unknown
      const err = await other
        .transaction(async (tx) => {
          await tx.execute(`INSERT INTO ${table()} VALUES (41, 'before the timeout')`)
          timeout = await tx
            .execute(`UPDATE ${table()} SET NOTE = 'theirs' WHERE ID = 40`)
            .catch((e) => e)
          await other.execute(`INSERT INTO ${table()} VALUES (42, 'after the timeout')`)
        })
        .catch((e) => e)
      expect(timeout).toMatchObject({ code: 'ROLLED_BACK', sqlcode: -911, reply: 'ABNUOWRM' })
      expect(err).toBeInstanceOf(Db2Error)
      expect(err.message).toMatch(/rolled back the transaction/)
    } finally {
      await conn.rollback()
      await conn.setAutocommit(true)
    }
    expect(await visible('ID IN (41, 42)')).toBe(0)
  })

  it('commits and rolls back with autocommit off', async () => {
    await conn.setAutocommit(false)
    try {
      await conn.execute(`INSERT INTO ${table()} VALUES (20, 'kept')`)
      await conn.commit()
      await conn.execute(`INSERT INTO ${table()} VALUES (21, 'dropped')`)
      await conn.rollback()
      await conn.execute(`INSERT INTO ${table()} VALUES (22, 'kept by setAutocommit')`)
    } finally {
      await conn.setAutocommit(true)
    }
    expect(await visible('ID IN (20, 21, 22)')).toBe(2)
    expect(await visible('ID = 21')).toBe(0)
  })

  it('reads uncommitted rows at UR but not at CS', async () => {
    await other.execute('SET CURRENT LOCK TIMEOUT 2')
    await conn.setAutocommit(false)
    try {
      await conn.execute(`INSERT INTO ${table()} VALUES (30, 'uncommitted')`)
      const copy = `INSERT INTO ${schema}.SEEN SELECT ID FROM ${table()} WHERE ID = 30`
      other.isolation = 'UR'
      expect((await other.execute(copy)).rowCount).toBe(1)
      expect(await other.transaction((tx) => tx.execute(copy), { isolation: 'UR' })).toMatchObject({
        rowCount: 1,
      })
      // CS with currently committed (Db2's default) sees the last committed
      // version: the row is not there yet.
      other.isolation = 'CS'
      expect((await other.execute(copy)).rowCount).toBe(0)
    } finally {
      await conn.rollback()
      await conn.setAutocommit(true)
      other.isolation = 'CS'
    }
  })

  it('runs statements at every isolation level', async () => {
    for (const level of ['UR', 'CS', 'RS', 'RR'] as const) {
      conn.isolation = level
      expect(await visible('ID = 1', conn)).toBe(1)
      await conn.transaction((tx) =>
        tx.execute(`UPDATE ${table()} SET NOTE = '${level}' WHERE ID = 1`),
      )
    }
    conn.isolation = 'CS'
    expect(await visible(`ID = 1 AND NOTE = 'RR'`)).toBe(1)
  })

  it('sets the current schema, path and client info', async () => {
    const c = await open({
      currentSchema: schema,
      clientInfo: { user: 'alice', workstation: 'ws-1', application: 'better-db2 tests' },
    })
    try {
      await c.execute('CREATE TABLE UNQUALIFIED (ID INTEGER)')
      expect((await c.execute(`INSERT INTO ${schema}.UNQUALIFIED VALUES (1)`)).rowCount).toBe(1)
      const mon =
        `UPDATE ${schema}.ONE SET ID = ID WHERE EXISTS (SELECT 1 FROM ` +
        'TABLE(MON_GET_CONNECTION(MON_GET_APPLICATION_HANDLE(), -1)) WHERE ' +
        "CLIENT_USERID = 'alice' AND CLIENT_WRKSTNNAME = 'ws-1' AND CLIENT_APPLNAME = 'better-db2 tests')"
      expect((await c.execute(mon)).rowCount).toBe(1)
      await c.setClientInfo({ application: "it's changed" })
      const appl = `UPDATE ${schema}.ONE SET ID = ID WHERE CURRENT CLIENT_APPLNAME = 'it''s changed' AND CURRENT CLIENT_USERID = 'alice'`
      expect((await c.execute(appl)).rowCount).toBe(1)

      const useFunction = `UPDATE ${schema}.ONE SET ID = ID WHERE ANSWER() = 42`
      await expect(c.execute(useFunction)).rejects.toMatchObject({ sqlcode: -440 })
      await c.setPath(['SYSIBM', 'SYSFUN', 'SYSPROC', schema])
      expect((await c.execute(useFunction)).rowCount).toBe(1)

      await c.setSchema('NO_SUCH_SCHEMA_X')
      await expect(c.execute('INSERT INTO UNQUALIFIED VALUES (2)')).rejects.toMatchObject({
        sqlcode: -204,
      })
    } finally {
      await c.close()
    }
  })

  it('applies settings from a connection string', async () => {
    const s = getDb2Server('default')
    const c = await connect(
      `DATABASE=${s.database};HOSTNAME=${s.host};PORT=${s.port};UID=${s.user};PWD=${s.password};` +
        `CURRENTSCHEMA=${schema.toLowerCase()};TXNISOLATION=1;AUTOCOMMIT=0;CLIENTUSERID=bob`,
    )
    try {
      expect(c.isolation).toBe('UR')
      expect(c.autocommit).toBe(false)
      expect(
        (await c.execute("UPDATE ONE SET ID = ID WHERE CURRENT CLIENT_USERID = 'bob'")).rowCount,
      ).toBe(1)
      await c.rollback()
    } finally {
      await c.close()
    }
  })
})
