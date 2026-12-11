import { describe, expect, it } from 'vitest'
import { useEmulator } from './helpers'

// Types beyond the common ones, as Db2 for z/OS sends them (emulated).

describe('DECFLOAT on Db2 for z/OS', () => {
  const z = useEmulator()

  it('round-trips DECFLOAT(16) and DECFLOAT(34) through literals and parameters', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE DF (ID INT, A DECFLOAT(16), B DECFLOAT(34))')
    await conn.execute("INSERT INTO DF VALUES (1, '123.4500', '-1E+10')")
    await conn.execute('INSERT INTO DF VALUES (?, ?, ?)', [
      2,
      '-0.05',
      '1234567890123456789012345678901234',
    ])
    await conn.execute('INSERT INTO DF VALUES (?, ?, ?)', [3, 'Infinity', null])
    const { rows, columns } = await conn.query('SELECT A, B FROM DF ORDER BY ID')
    expect(rows).toEqual([
      { A: '123.4500', B: '-1E+10' },
      { A: '-0.05', B: '1234567890123456789012345678901234' },
      { A: 'Infinity', B: null },
    ])
    expect(columns.map((c) => [c.typeName, c.length, c.precision])).toEqual([
      ['DECFLOAT', 8, 16],
      ['DECFLOAT', 16, 34],
    ])
  })

  it('returns numbers with decimal: number', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE DFN (A DECFLOAT(16))')
    await conn.execute('INSERT INTO DFN VALUES (?)', [2.5])
    const { rows } = await conn.query('SELECT A FROM DFN', [], { types: { decimal: 'number' } })
    expect(rows).toEqual([{ A: 2.5 }])
  })
})

describe('TIMESTAMP WITH TIME ZONE on Db2 for z/OS', () => {
  const z = useEmulator()

  it('reads values with their zone, as strings or as Dates', async () => {
    const conn = await z.connect()
    await conn.execute(
      'CREATE TABLE TZ (ID INT, A TIMESTAMP WITH TIME ZONE, B TIMESTAMP(0) WITH TIME ZONE)',
    )
    await conn.execute(
      "INSERT INTO TZ VALUES (1, '2024-02-29-13.45.30.123456+05:30', '2024-02-29-13.45.30-08:00')",
    )
    const { rows, columns } = await conn.query('SELECT A, B FROM TZ WHERE ID = 1')
    expect(rows).toEqual([
      { A: '2024-02-29 13:45:30.123456+05:30', B: '2024-02-29 13:45:30-08:00' },
    ])
    expect(columns.map((c) => [c.typeName, c.length, c.scale])).toEqual([
      ['TIMESTAMP WITH TIME ZONE', 32, 6],
      ['TIMESTAMP WITH TIME ZONE', 25, 0],
    ])
    const dates = await conn.query('SELECT A, B FROM TZ WHERE ID = 1', [], {
      types: { dates: 'date' },
    })
    expect(dates.rows).toEqual([
      { A: new Date('2024-02-29T08:15:30.123Z'), B: new Date('2024-02-29T21:45:30Z') },
    ])
  })

  it('sends strings and Dates as parameters', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE TZP (ID INT, A TIMESTAMP(3) WITH TIME ZONE)')
    await conn.execute('INSERT INTO TZP VALUES (?, ?)', [1, '2024-02-29 13:45:30.5-03:00'])
    await conn.execute('INSERT INTO TZP VALUES (?, ?)', [2, new Date('2024-02-29T13:45:30.25Z')])
    const { rows } = await conn.query('SELECT A FROM TZP ORDER BY ID')
    expect(rows).toEqual([
      { A: '2024-02-29 13:45:30.500-03:00' },
      { A: '2024-02-29 13:45:30.250+00:00' },
    ])
  })
})

describe('XML and the other z/OS types', () => {
  const z = useEmulator()

  it('reads XML as UTF-8 text in an EBCDIC subsystem, whatever its size', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE X (ID INT, DOC XML)')
    const big = `<doc>${'<r>ü☃😀</r>'.repeat(5000)}</doc>`
    await conn.execute('INSERT INTO X VALUES (?, ?)', [1, '<a b="1">ü</a>'])
    await conn.execute('INSERT INTO X VALUES (?, ?)', [2, big])
    await conn.execute('INSERT INTO X (ID) VALUES (3)')
    const { rows, columns } = await conn.query('SELECT DOC FROM X ORDER BY ID')
    expect(rows).toEqual([{ DOC: '<a b="1">ü</a>' }, { DOC: big }, { DOC: null }])
    expect(columns[0]!.typeName).toBe('XML')
  })

  it('ends a query with SQLCODE -332 for GRAPHIC data with no CCSID, and stays usable', async () => {
    const conn = await z.connect()
    // MIXED DATA = NO: the EBCDIC subsystem has no graphic CCSID (65534).
    await conn.execute('CREATE TABLE G (V VARGRAPHIC(10))')
    await conn.execute("INSERT INTO G VALUES ('ab')")
    await expect(conn.query('SELECT V FROM G')).rejects.toMatchObject({ sqlcode: -332 })
    expect((await conn.query('SELECT 1 AS ONE FROM SYSIBM.SYSDUMMY1')).rows).toEqual([{ ONE: 1 }])
  })

  it('accepts the long and alternative type names', async () => {
    const conn = await z.connect()
    await conn.execute(
      'CREATE TABLE N (A CHARACTER LARGE OBJECT(1K), B BINARY LARGE OBJECT(1K), ' +
        'C LONG VARCHAR, D CHARACTER VARYING(10), E NUMERIC(5,2), F DOUBLE PRECISION)',
    )
    await conn.execute('INSERT INTO N VALUES (?, ?, ?, ?, ?, ?)', [
      'abc',
      Buffer.from([1]),
      'long',
      'var',
      '-1.5',
      2.5,
    ])
    const { rows, columns } = await conn.query('SELECT * FROM N')
    expect(rows).toEqual([
      { A: 'abc', B: Buffer.from([1]), C: 'long', D: 'var', E: '-1.50', F: 2.5 },
    ])
    expect(columns.map((c) => c.typeName)).toEqual([
      'CLOB',
      'BLOB',
      'VARCHAR',
      'VARCHAR',
      'DECIMAL',
      'DOUBLE',
    ])
  })
})

describe('IBM i types', () => {
  const z = useEmulator({ profile: 'ibmi' })

  it('reads BOOLEAN, zoned NUMERIC and national character columns', async () => {
    const conn = await z.connect()
    await conn.execute(
      'CREATE TABLE I (ID INT, B BOOLEAN, N NUMERIC(7,2), D DECIMAL(7,2), ' +
        'NC NCHAR(3), NV NVARCHAR(10), NL NCLOB(1K))',
    )
    await conn.execute('INSERT INTO I VALUES (1, TRUE, -12.5, 3.25, ?, ?, ?)', [
      'ü☃',
      'Grüße 😀',
      'λ',
    ])
    await conn.execute('INSERT INTO I (ID, B, N) VALUES (?, ?, ?)', [2, false, '0.01'])
    await conn.execute("INSERT INTO I (ID, B) VALUES (3, 'true')")
    const { rows, columns } = await conn.query('SELECT B, N, D, NC, NV, NL FROM I ORDER BY ID')
    expect(rows).toEqual([
      { B: true, N: '-12.50', D: '3.25', NC: 'ü☃ ', NV: 'Grüße 😀', NL: 'λ' },
      { B: false, N: '0.01', D: null, NC: null, NV: null, NL: null },
      { B: true, N: null, D: null, NC: null, NV: null, NL: null },
    ])
    expect(columns.map((c) => c.typeName)).toEqual([
      'BOOLEAN',
      'ZONED',
      'DECIMAL',
      'GRAPHIC',
      'VARGRAPHIC',
      'DBCLOB',
    ])
  })
})
