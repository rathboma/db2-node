import { describe, expect, it } from 'vitest'
import { Db2SqlError } from '../../src'
import { useEmulator } from './helpers'

describe('SQL on Db2 for z/OS', () => {
  const z = useEmulator()

  it('reports SQL errors with EBCDIC tokens from the single-byte slot', async () => {
    const conn = await z.connect()
    const err = await conn.query('SELECT * FROM NO_SUCH_TABLE').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({
      sqlcode: -204,
      sqlstate: '42704',
      tokens: ['IBMUSER.NO_SUCH_TABLE'],
    })
    await conn.execute('CREATE TABLE K (ID INT NOT NULL PRIMARY KEY)')
    await conn.execute('INSERT INTO K VALUES (1)')
    await expect(conn.execute('INSERT INTO K VALUES (1)')).rejects.toMatchObject({ sqlcode: -803 })
  })

  it('reads results that span many query blocks', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE BIG (ID INT NOT NULL, V VARCHAR(200))')
    const values = Array.from({ length: 3000 }, (_, i) => [i, `row ${i} `.padEnd(150, 'x')])
    const { rowCounts } = await conn.executeBatch('INSERT INTO BIG VALUES (?, ?)', values)
    expect(rowCounts.reduce((a, b) => a + b, 0)).toBe(3000)
    const { rows } = await conn.query('SELECT ID, V FROM BIG ORDER BY ID')
    expect(rows).toHaveLength(3000)
    expect(rows[2999]).toEqual({ ID: 2999, V: 'row 2999 '.padEnd(150, 'x') })
    let n = 0
    for await (const row of conn.stream<{ ID: number }>('SELECT ID FROM BIG ORDER BY ID')) {
      expect(row.ID).toBe(n++)
    }
    expect(n).toBe(3000)
  })

  it('reads FOR UPDATE cursors a row at a time (fixed row protocol)', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE FU (ID INT)')
    await conn.execute('INSERT INTO FU VALUES (1), (2), (3)')
    const { rows } = await conn.query('SELECT ID FROM FU ORDER BY ID FOR UPDATE')
    expect(rows).toEqual([{ ID: 1 }, { ID: 2 }, { ID: 3 }])
  })

  it('rolls back and reports a second writer as -911', async () => {
    const a = await z.connect({ autocommit: false })
    const b = await z.connect()
    await a.execute('CREATE TABLE TX (ID INT)')
    await a.commit()
    await a.execute('INSERT INTO TX VALUES (1)')
    await expect(b.execute('INSERT INTO TX VALUES (2)')).rejects.toMatchObject({ sqlcode: -911 })
    await a.rollback()
    expect((await b.query('SELECT COUNT(*) AS N FROM TX')).rows).toEqual([{ N: 0 }])
  })

  it('sets client information with SET CLIENT in EXCSQLSET', async () => {
    const conn = await z.connect({ clientInfo: { application: 'beekeeper', user: 'enduser' } })
    const { rows } = await conn.query(
      'SELECT CURRENT CLIENT_APPLNAME AS A, CURRENT CLIENT_USERID AS U FROM SYSIBM.SYSDUMMY1',
    )
    expect(rows).toEqual([{ A: 'beekeeper', U: 'enduser' }])
  })

  it('counts rows changed and finds none to update', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE UP (ID INT)')
    await conn.execute('INSERT INTO UP VALUES (1), (2)')
    expect((await conn.execute('UPDATE UP SET ID = ID + 10')).rowCount).toBe(2)
    expect((await conn.execute('DELETE FROM UP WHERE ID = 99')).rowCount).toBe(0)
  })
})

describe('packages bound in a site collection', () => {
  const z = useEmulator({ packages: ['DSNCOLL.SYS*'] })

  it('fails with -805 in NULLID', async () => {
    const conn = await z.connect()
    await expect(conn.query('SELECT 1 FROM SYSIBM.SYSDUMMY1')).rejects.toMatchObject({
      sqlcode: -805,
      sqlstate: '51002',
    })
  })

  it('works with packageCollection', async () => {
    const conn = await z.connect({ packageCollection: 'DSNCOLL' })
    expect((await conn.query('SELECT 1 AS X FROM SYSIBM.SYSDUMMY1')).rows).toEqual([{ X: 1 }])
  })
})

describe('a subsystem with only the large JDBC packages (SYSLHxyy)', () => {
  const z = useEmulator({ packages: ['NULLID.SYSL*', 'NULLID.SYSSTAT'] })

  it('runs statements in the SYSLH packages on z/OS', async () => {
    const conn = await z.connect()
    expect((await conn.query('SELECT 1 AS X FROM SYSIBM.SYSDUMMY1')).rows).toEqual([{ X: 1 }])
    await conn.execute('CREATE TABLE L (ID INT)')
    await conn.execute('INSERT INTO L VALUES (?)', [5])
    expect((await conn.query('SELECT ID FROM L')).rows).toEqual([{ ID: 5 }])
  })
})

describe('a z/OS subsystem with only the small packages (SYSSHxyy)', () => {
  const z = useEmulator({ packages: ['NULLID.SYSS*', 'NULLID.SYSSTAT'] })

  it('fails with -805 by default and works with largePackages: false', async () => {
    const conn = await z.connect()
    await expect(conn.query('SELECT 1 AS X FROM SYSIBM.SYSDUMMY1')).rejects.toMatchObject({
      sqlcode: -805,
    })
    const small = await z.connect({ largePackages: false })
    expect((await small.query('SELECT 1 AS X FROM SYSIBM.SYSDUMMY1')).rows).toEqual([{ X: 1 }])
  })
})

describe.each([7, 8, 9])('SQLAM level %i', (sqlam) => {
  const z = useEmulator({ sqlam })

  it('describes columns with the SQLDARD layout of that level', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE S (ID INT NOT NULL, NAME VARCHAR(20))')
    await conn.execute('INSERT INTO S VALUES (?, ?)', [1, 'one'])
    const { rows, columns } = await conn.query('SELECT ID, NAME FROM S WHERE ID = ?', [1])
    expect(rows).toEqual([{ ID: 1, NAME: 'one' }])
    expect(columns.map((c) => [c.name, c.typeName, c.nullable])).toEqual([
      ['ID', 'INTEGER', false],
      ['NAME', 'VARCHAR', true],
    ])
  })
})

describe('prepared statements across commits (KEEPDYNAMIC NO)', () => {
  const z = useEmulator()

  it('reuses a prepared statement after autocommit commits', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE P (ID INT)')
    const insert = await conn.prepare('INSERT INTO P VALUES (?)')
    await insert.execute([1])
    await insert.execute([2])
    await insert.executeBatch([[3], [4], [5]], { rowsPerRequest: 2 })
    const select = await conn.prepare('SELECT ID FROM P ORDER BY ID')
    const read = async () => {
      const rows = []
      for await (const row of await select.open()) rows.push(row)
      return rows
    }
    expect(await read()).toHaveLength(5)
    await conn.execute('INSERT INTO P VALUES (6)')
    expect(await read()).toHaveLength(6)
  })
})

describe('stopping the server with a unit of work open', () => {
  const z = useEmulator()

  it('closes cleanly', async () => {
    const conn = await z.connect({ autocommit: false })
    await conn.execute('CREATE TABLE U (ID INT)')
    await conn.execute('INSERT INTO U VALUES (1)')
  })
})
