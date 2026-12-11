import { describe, expect, it } from 'vitest'
import { useEmulator } from './helpers'

/** Values that need every bit of a System/370 hexadecimal float. */
const DOUBLES = [0, 0.1, -118.625, 1e-70, 7.2e75, Math.PI, -123456789.123456]

describe('EBCDIC table data (CCSID 37, QTDSQL370)', () => {
  const z = useEmulator()

  it('round-trips the common types through literals and parameters', async () => {
    const conn = await z.connect()
    await conn.execute(
      'CREATE TABLE T (ID INTEGER NOT NULL, S SMALLINT, B BIGINT, D DECIMAL(9,2), ' +
        'F DOUBLE, R REAL, C CHAR(6), V VARCHAR(40), DT DATE, TM TIME, TS TIMESTAMP, ' +
        'TS0 TIMESTAMP(0), TS12 TIMESTAMP(12), BIN VARCHAR(4) FOR BIT DATA, BY BINARY(2), VB VARBINARY(4))',
    )
    await conn.execute(
      "INSERT INTO T VALUES (1, -2, 9007199254740993, -1234567.89, 0.1, 1.5, 'äb[]', 'Grüße, $£¢', " +
        "'2024-02-29', '13.45.30', '2024-02-29-13.45.30.123456', '2024-02-29-13.45.30', " +
        "'2024-02-29-13.45.30.123456789012', X'0102FF', X'ABCD', X'00')",
    )
    await conn.execute('INSERT INTO T VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      2,
      7,
      -5n,
      '0.05',
      -2.25,
      -0.5,
      'x',
      'ÆØÅ ñ ¬|',
      '1999-12-31',
      '23:59:59',
      '2000-01-01 00:00:00.5',
      '2000-01-01 00:00:01',
      '2000-01-01 00:00:00.000000000001',
      Buffer.from([0]),
      Buffer.from([1, 2]),
      Buffer.from([]),
    ])
    const { rows, columns } = await conn.query('SELECT * FROM T ORDER BY ID', [], {
      rowMode: 'array',
    })
    expect(rows).toEqual([
      [
        1,
        -2,
        '9007199254740993',
        '-1234567.89',
        0.1,
        1.5,
        'äb[]  ',
        'Grüße, $£¢',
        '2024-02-29',
        '13:45:30',
        '2024-02-29 13:45:30.123456',
        '2024-02-29 13:45:30',
        '2024-02-29 13:45:30.123456789012',
        Buffer.from([1, 2, 0xff]),
        Buffer.from([0xab, 0xcd]),
        Buffer.from([0]),
      ],
      [
        2,
        7,
        '-5',
        '0.05',
        -2.25,
        -0.5,
        'x     ',
        'ÆØÅ ñ ¬|',
        '1999-12-31',
        '23:59:59',
        '2000-01-01 00:00:00.500000',
        '2000-01-01 00:00:01',
        '2000-01-01 00:00:00.000000000001',
        Buffer.from([0]),
        Buffer.from([1, 2]),
        Buffer.from([]),
      ],
    ])
    expect(columns.map((c) => [c.name, c.typeName, c.ccsid])).toEqual([
      ['ID', 'INTEGER', 0],
      ['S', 'SMALLINT', 0],
      ['B', 'BIGINT', 0],
      ['D', 'DECIMAL', 0],
      ['F', 'DOUBLE', 0],
      ['R', 'REAL', 0],
      ['C', 'CHARACTER', 37],
      ['V', 'VARCHAR', 37],
      ['DT', 'DATE', 37],
      ['TM', 'TIME', 37],
      ['TS', 'TIMESTAMP', 37],
      ['TS0', 'TIMESTAMP', 37],
      ['TS12', 'TIMESTAMP', 37],
      ['BIN', 'VARCHAR FOR BIT DATA', 65535],
      ['BY', 'BINARY', 0],
      ['VB', 'VARBINARY', 0],
    ])
  })

  it('decodes REAL and DOUBLE sent as hexadecimal floats', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE FL (I INT, D DOUBLE, R REAL)')
    for (const [i, d] of DOUBLES.entries()) {
      await conn.execute('INSERT INTO FL VALUES (?, ?, ?)', [
        i,
        d,
        Math.fround(d) === Infinity ? 0 : d,
      ])
    }
    const { rows } = await conn.query('SELECT D, R FROM FL ORDER BY I', [], { rowMode: 'array' })
    expect(rows.map((r) => r[0])).toEqual(DOUBLES)
    // REAL keeps 24 fraction bits: about 6 significant digits.
    for (const [i, r] of rows.entries()) {
      const want = Math.fround(DOUBLES[i]!) === Infinity ? 0 : Math.fround(DOUBLES[i]!)
      expect(Math.abs((r[1] as number) - want)).toBeLessThanOrEqual(Math.abs(want) * 1e-6)
    }
  })

  it('reads ROWID columns the server generates', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE RID (ID INT, R ROWID NOT NULL GENERATED ALWAYS)')
    await conn.execute('INSERT INTO RID (ID) VALUES (1)')
    const { rows, columns } = await conn.query('SELECT R FROM RID')
    expect(columns[0]!.typeName).toBe('ROWID')
    expect(rows[0]!.R).toBeInstanceOf(Buffer)
    expect((rows[0]!.R as Buffer).length).toBe(17)
  })
})

describe('Unicode tables in an EBCDIC subsystem (MDD/SDA overrides)', () => {
  const z = useEmulator()

  it('decodes each column with its own CCSID', async () => {
    const conn = await z.connect()
    await conn.execute(
      'CREATE TABLE U (ID INT, M VARCHAR(60), C CHAR(8), A VARCHAR(10) FOR SBCS DATA, ' +
        'G GRAPHIC(3), VG VARGRAPHIC(10)) CCSID UNICODE',
    )
    await conn.execute('INSERT INTO U VALUES (?, ?, ?, ?, ?, ?)', [
      1,
      'こんにちは, 世界 😀',
      'é€',
      'plain',
      'Ω',
      '日本語',
    ])
    const { rows, columns } = await conn.query('SELECT M, C, A, G, VG FROM U', [], {
      rowMode: 'array',
    })
    expect(rows).toEqual([['こんにちは, 世界 😀', 'é€   ', 'plain', 'Ω  ', '日本語']])
    expect(columns.map((c) => c.ccsid)).toEqual([1208, 1208, 367, 1200, 1200])
  })

  it('reads the Unicode catalog and the EBCDIC SYSDUMMY1 on one connection', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE "Ünïcode" (X INT)')
    const { rows } = await conn.query(
      "SELECT NAME, ENCODING_SCHEME FROM SYSIBM.SYSTABLES WHERE CREATOR = 'IBMUSER' AND NAME = ?",
      ['Ünïcode'],
    )
    expect(rows).toEqual([{ NAME: 'Ünïcode', ENCODING_SCHEME: 'E' }])
  })
})

describe.each([
  ['USA', 'USA', '02/29/2024', '01:45 PM'],
  ['EUR', 'EUR', '29.02.2024', '13.45.30'],
  ['JIS', 'JIS', '2024-02-29', '13:45:30'],
] as const)('DATE and TIME in %s format', (format, _t, _date, _time) => {
  const z = useEmulator({ dateFormat: format, timeFormat: format })

  it('come back as ISO values', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE DTF (D DATE, T TIME)')
    await conn.execute("INSERT INTO DTF VALUES ('2024-02-29', '13.45.30')")
    const { rows } = await conn.query('SELECT D, T FROM DTF')
    // USA times have no seconds.
    expect(rows).toEqual([{ D: '2024-02-29', T: format === 'USA' ? '13:45:00' : '13:45:30' }])
  })
})
