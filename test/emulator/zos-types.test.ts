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
