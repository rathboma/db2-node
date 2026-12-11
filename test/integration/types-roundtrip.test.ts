import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Connection } from '../../src'
import { typed } from '../../src/types'
import { describeWithProfile, suiteSchemaName } from './harness/server'
import { openConnection, rawExecute, rawQuery } from './helpers/raw-query'

// Parameters and values round-tripped through a real Db2 (#44-#52, #29):
// every value goes in as a parameter (SQLDTA, EXTDTA for LOBs) and comes back
// in a row, both through CAST in a SELECT and through a table.

describeWithProfile('default')('data types: round trips', () => {
  let conn: Connection
  let schema: string

  beforeAll(async () => {
    conn = await openConnection()
    schema = suiteSchemaName('types')
    await conn.execute(`CREATE SCHEMA ${schema}`)
  })
  afterAll(async () => {
    if (!conn) return
    await conn.execute(`DROP TABLE ${schema}.T`).catch(() => {})
    await conn.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await conn.close()
  })

  /** SELECT CAST(? AS type) for one value; returns what came back. */
  const echo = async (type: string, value: unknown, types = {}) => {
    const { rows } = await rawQuery(
      conn,
      `SELECT CAST(? AS ${type}) FROM SYSIBM.SYSDUMMY1`,
      [value],
      types,
    )
    return rows[0]![0]
  }

  describe('integers (#44)', () => {
    it.each([
      ['SMALLINT', -32768],
      ['SMALLINT', 32767],
      ['INTEGER', -2147483648],
      ['INTEGER', 2147483647],
    ])('%s %d', async (type, v) => {
      expect(await echo(type, v)).toBe(v)
    })

    it.each(['-9223372036854775808', '9223372036854775807', '0'])('BIGINT %s', async (v) => {
      expect(await echo('BIGINT', v)).toBe(v)
      expect(await echo('BIGINT', BigInt(v), { bigint: 'bigint' })).toBe(BigInt(v))
    })

    it('BIGINT as number', async () => {
      expect(await echo('BIGINT', 2 ** 53 - 1, { bigint: 'number' })).toBe(2 ** 53 - 1)
    })
  })

  describe('floating point (#44)', () => {
    it.each([
      [1.1, 1.1],
      [3.4e38, 3.4e38],
      [-1.1754944e-38, -1.1754944e-38],
      [16777217, 16777216],
      [0, 0],
    ])('REAL %d comes back as %d', async (sent, back) => {
      expect(await echo('REAL', sent)).toBe(back)
    })
    // Db2 has no subnormals and turns -0 into 0.
    it.each([Number.MAX_VALUE, -2.2250738585072014e-308, 0.1 + 0.2, 0])('DOUBLE %d', async (v) => {
      expect(await echo('DOUBLE', v)).toBe(v)
    })
  })

  describe('DECIMAL and NUMERIC (#45)', () => {
    it.each([
      ['DECIMAL(31, 0)', '9999999999999999999999999999999'],
      ['DECIMAL(31, 0)', '-9999999999999999999999999999999'],
      ['DECIMAL(31, 31)', '0.1234567890123456789012345678901'],
      ['DECIMAL(31, 31)', '-0.0000000000000000000000000000001'],
      ['DECIMAL(10, 2)', '-12345678.90'],
      ['NUMERIC(5, 2)', '0.00'],
      ['DECIMAL(1, 0)', '-1'],
    ])('%s %s', async (type, v) => {
      expect(await echo(type, v)).toBe(v)
    })
    it('as numbers on request', async () => {
      expect(await echo('DECIMAL(9, 2)', '12.50', { decimal: 'number' })).toBe(12.5)
    })
  })

  describe('DECFLOAT (#46)', () => {
    it.each([
      ['DECFLOAT(16)', '9.999999999999999E+384'],
      ['DECFLOAT(16)', '-1E-398'],
      ['DECFLOAT(16)', '-0'],
      ['DECFLOAT(16)', 'NaN'],
      ['DECFLOAT(16)', '-Infinity'],
      ['DECFLOAT(34)', '9.999999999999999999999999999999999E+6144'],
      ['DECFLOAT(34)', '1E-6176'],
      ['DECFLOAT(34)', '3.141592653589793238462643383279503'],
      ['DECFLOAT(34)', '-SNaN'],
      ['DECFLOAT(34)', 'Infinity'],
      ['DECFLOAT(34)', '1234.5000'],
    ])('%s %s', async (type, v) => {
      const digits = type === 'DECFLOAT(16)' ? 16 : 34
      expect(await echo(type, typed('DECFLOAT', v, { digits }))).toBe(v)
    })
    it('rounds extra digits half-even, as Db2 does', async () => {
      const sent = typed('DECFLOAT', '1.23456789012345650', { digits: 16 })
      expect(await echo('DECFLOAT(16)', sent)).toBe('1.234567890123456')
    })
  })

  describe('dates and times (#47)', () => {
    it.each([
      ['DATE', '2024-02-29'],
      ['DATE', '0001-01-01'],
      ['TIME', '23:59:59'],
      ['TIMESTAMP(0)', '2024-02-29 13:45:30'],
      ['TIMESTAMP', '2024-02-29 13:45:30.123456'],
      ['TIMESTAMP(12)', '9999-12-31 23:59:59.999999999999'],
    ])('%s %s', async (type, v) => {
      expect(await echo(type, v)).toBe(v)
    })
    it('TIMESTAMP(12) keeps every digit by default', async () => {
      const v = '2024-02-29 13:45:30.123456789012'
      expect(await echo('TIMESTAMP(12)', v)).toBe(v)
    })
    it('maps to Date in local time when asked', async () => {
      const d = new Date(2024, 1, 29, 13, 45, 30, 123)
      expect(await echo('TIMESTAMP(3)', d, { dates: 'date' })).toEqual(d)
      expect(await echo('DATE', d, { dates: 'date' })).toEqual(new Date(2024, 1, 29))
    })
  })

  describe('character and binary (#48, #29)', () => {
    const text = 'héllo wörld € 日本語 😀 Ωμέγα'
    it.each([
      ['VARCHAR(100)', text],
      ['CHAR(5)', 'ab   '],
      ['VARCHAR(10)', ''],
      ['VARGRAPHIC(40)', text],
      ['GRAPHIC(3)', '日  '],
      ['CLOB(1K)', text],
      ['DBCLOB(1K)', text],
      ['CLOB(1K)', ''],
      ['DBCLOB(1K)', ''],
    ])('%s round-trips non-ASCII text', async (type, v) => {
      expect(await echo(type, v)).toBe(v)
    })
    it('pads CHAR to its length', async () => {
      expect(await echo('CHAR(5)', 'ab')).toBe('ab   ')
    })
    it.each([
      ['VARBINARY(8)', Buffer.from('00ff7f80', 'hex')],
      ['BINARY(4)', Buffer.from('00ff7f80', 'hex')],
      ['VARCHAR(8) FOR BIT DATA', Buffer.from('000102', 'hex')],
      ['VARBINARY(8)', Buffer.alloc(0)],
      ['BLOB(1K)', Buffer.from('cafe', 'hex')],
      ['BLOB(1K)', Buffer.alloc(0)],
    ])('%s round-trips bytes', async (type, v) => {
      expect(await echo(type, v)).toEqual(v)
    })
  })

  describe('through a table (#52)', () => {
    beforeAll(async () => {
      await conn.execute(`CREATE TABLE ${schema}.T (
        ID INTEGER NOT NULL, S SMALLINT, I INTEGER, B BIGINT, R REAL, D DOUBLE,
        DEC DECIMAL(15, 3), DF16 DECFLOAT(16), DF34 DECFLOAT(34), C CHAR(4), V VARCHAR(40),
        G VARGRAPHIC(20), BIN VARBINARY(8), DT DATE, TM TIME, TS TIMESTAMP(9),
        BOOL BOOLEAN, BL BLOB(100M), CL CLOB(1M), X XML)`)
    })

    const row = [
      1,
      -7,
      42,
      '-9007199254740993',
      0.5,
      1e-300,
      '-123456789012.345',
      '1.5E+10',
      '-0.000001',
      'ab  ',
      'naïve ☃',
      '日本',
      Buffer.from('0001', 'hex'),
      '2000-01-01',
      '12:00:00',
      '2000-01-01 00:00:00.123456789',
      1,
      Buffer.from('ffee', 'hex'),
      'clob ☃',
      '<x a="1">ü</x>',
    ]

    it('inserts every type with described parameters and reads it back', async () => {
      await rawExecute(conn, `INSERT INTO ${schema}.T VALUES (${row.map(() => '?').join(', ')})`, [
        ...row.slice(0, 16),
        true,
        ...row.slice(17),
      ])
      const { rows, params } = await rawQuery(conn, `SELECT * FROM ${schema}.T WHERE ID = ?`, [1])
      expect(params).toHaveLength(1)
      expect(rows).toEqual([row])
    })

    it('inserts NULL into every column', async () => {
      const nulls = row.map((_, i) => (i === 0 ? 2 : null))
      await rawExecute(
        conn,
        `INSERT INTO ${schema}.T VALUES (${row.map(() => '?').join(', ')})`,
        nulls,
      )
      const { rows } = await rawQuery(conn, `SELECT * FROM ${schema}.T WHERE ID = 2`)
      expect(rows).toEqual([nulls])
    })

    it('inserts and reads a 50 MB BLOB (#49)', async () => {
      const big = Buffer.alloc(50 * 1024 * 1024)
      for (let i = 0; i < big.length; i += 4096) big.writeUInt32BE(i, i)
      await rawExecute(conn, `INSERT INTO ${schema}.T (ID, BL) VALUES (?, ?)`, [3, big])
      const { rows } = await rawQuery(conn, `SELECT BL FROM ${schema}.T WHERE ID = 3`)
      expect((rows[0]![0] as Buffer).equals(big)).toBe(true)
    }, 120_000)
  })
})
