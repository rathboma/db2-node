import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Connection } from '../../src'
import { ALL_TYPES_COLUMNS, ALL_TYPES_ROWS } from '../helpers/seed-values'
import { describeWithClp } from './harness/server'
import { openConnection, rawQuery } from './helpers/raw-query'

// Reading every seed column type from a real Db2 (#41-#51): SQLDARD column
// metadata, QRYDSC layouts, QRYDTA rows and EXTDTA LOB values.

describeWithClp('default')('data types: reading the seed', () => {
  let conn: Connection

  beforeAll(async () => {
    conn = await openConnection()
  })
  afterAll(async () => {
    await conn?.close()
  })

  it.each([
    ['DB2NODE.ALL_TYPES', [0, 1, 2]],
    ['DB2NODE.ALL_TYPES_NN', [1, 2]],
  ])('decodes every column of %s', async (table, expected) => {
    const { columns, rows } = await rawQuery(conn, `SELECT * FROM ${table} ORDER BY ID`)
    expect(columns.map((c) => [c.name, c.typeName])).toEqual(ALL_TYPES_COLUMNS)
    expect(rows).toEqual(expected.map((i) => ALL_TYPES_ROWS[i]))
  })

  it('describes columns the way SYSCAT.COLUMNS does', async () => {
    const { columns } = await rawQuery(conn, 'SELECT * FROM DB2NODE.ALL_TYPES')
    const catalog = await rawQuery(
      conn,
      `SELECT COLNAME, TYPENAME, LENGTH, SCALE, NULLS, KEYSEQ FROM SYSCAT.COLUMNS
       WHERE TABSCHEMA = 'DB2NODE' AND TABNAME = 'ALL_TYPES' ORDER BY COLNO`,
    )
    expect(catalog.rows).toHaveLength(columns.length)
    catalog.rows.forEach(([name, typeName, length, scale, nulls, keyseq], i) => {
      const c = columns[i]!
      expect(c.name).toBe(name)
      expect(c.nullable).toBe(nulls === 'Y')
      expect(c.keyMember).toBe(keyseq !== null)
      expect(c.schema).toBe('DB2NODE')
      expect(c.table).toBe('ALL_TYPES')
      expect(c.baseColumn).toBe(name)
      if (typeName === 'DECIMAL') {
        expect([c.precision, c.scale]).toEqual([length, scale])
      } else if (typeName === 'TIMESTAMP') {
        expect(c.scale).toBe(scale)
      } else if (typeName === 'BOOLEAN') {
        expect(c.typeName).toBe('SMALLINT')
      } else if (typeName === 'DATE' || typeName === 'TIME') {
        // The catalog has the stored size (4, 3); the SQLDA the character length.
        expect(c.length, String(name)).toBe(typeName === 'DATE' ? 10 : 8)
      } else if (typeName !== 'XML') {
        expect.soft(c.length, String(name)).toBe(length)
        expect.soft(c.typeName, String(name)).toMatch(new RegExp(`^${String(typeName).trim()}`))
      }
    })
  })

  it('reads LOBs past 32 KB, which arrive in continued EXTDTA objects', async () => {
    const { rows } = await rawQuery(
      conn,
      'SELECT ID, C_BLOB, C_CLOB, C_XML FROM DB2NODE.LOBS ORDER BY ID',
    )
    expect(rows.map((r) => r[0])).toEqual([1, 2, 3])
    const [small, large, empty] = rows
    expect(small).toEqual([
      1,
      Buffer.from('cafebabe', 'hex'),
      'short text',
      '<doc><item id="1"/></doc>',
    ])
    const pattern = Buffer.from('00112233445566778899AABBCCDDEEFF', 'hex')
    expect(large![1]).toEqual(Buffer.concat(new Array<Buffer>(6250).fill(pattern)))
    expect(large![2]).toBe('0123456789'.repeat(10000))
    expect(large![3]).toBe(`<doc>${'<row>value</row>'.repeat(2000)}</doc>`)
    expect(empty).toEqual([3, null, null, null])
  })
})
