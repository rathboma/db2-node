import { describe, expect, it } from 'vitest'
import { Db2Error } from '../../src'
import { useEmulator } from './helpers'

describe('connecting to Db2 for z/OS', () => {
  const z = useEmulator()

  it('reads the server identity from EBCDIC DDM strings', async () => {
    const conn = await z.connect()
    expect(conn.server).toMatchObject({
      product: 'ZOS',
      productId: 'DSN13015',
      typdefnam: 'QTDSQL370',
      hexFloat: true,
      littleEndian: false,
      serverClass: 'QDB2',
      ccsids: { sbc: 37, dbc: 65534, mbc: 65534 },
    })
  })

  it('runs a statement against SYSIBM.SYSDUMMY1', async () => {
    const conn = await z.connect()
    const { rows } = await conn.query('SELECT IBMREQD, CURRENT SERVER AS LOC FROM SYSIBM.SYSDUMMY1')
    expect(rows).toEqual([{ IBMREQD: 'Y', LOC: 'DSNLOC1' }])
  })

  it('fails with RDBNFNRM for an unknown location', async () => {
    await expect(z.connect({ database: 'NOSUCH' })).rejects.toBeInstanceOf(Db2Error)
  })
})

describe('a subsystem with a user list', () => {
  const z = useEmulator({ users: { IBMUSER: 'SYS1' } })

  it('accepts the right password', async () => {
    const conn = await z.connect()
    expect(conn.server.product).toBe('ZOS')
  })

  it('refuses a wrong one', async () => {
    await expect(z.connect({ password: 'nope' })).rejects.toMatchObject({
      name: 'Db2AuthenticationError',
    })
  })
})

describe('a subsystem that grants UNICODEMGR', () => {
  const z = useEmulator({ unicodeManager: true })

  it('switches DDM strings to UTF-8 after EXCSAT', async () => {
    const conn = await z.connect()
    const { rows } = await conn.query('SELECT 1 AS ONE FROM SYSIBM.SYSDUMMY1')
    expect(rows).toEqual([{ ONE: 1 }])
  })
})

describe('a subsystem that leaves out missing CCSIDs', () => {
  const z = useEmulator({ omitNoCcsid: true })

  it('connects with only CCSIDSBC in ACCRDBRM', async () => {
    const conn = await z.connect()
    expect(conn.server.ccsids.sbc).toBe(37)
    const { rows } = await conn.query("SELECT 'abc' AS S FROM SYSIBM.SYSDUMMY1")
    expect(rows).toEqual([{ S: 'abc' }])
  })
})

describe('Db2 for IBM i', () => {
  const z = useEmulator({ profile: 'ibmi' })

  it('reads QTDSQL400 data: big-endian, IEEE floats', async () => {
    const conn = await z.connect()
    expect(conn.server).toMatchObject({ product: 'IBMI', typdefnam: 'QTDSQL400', hexFloat: false })
    await conn.execute('CREATE TABLE F (R REAL, D DOUBLE, I INTEGER)')
    await conn.execute('INSERT INTO F VALUES (?, ?, ?)', [1.5, -118.625, -7])
    expect((await conn.query('SELECT R, D, I FROM F')).rows).toEqual([
      { R: 1.5, D: -118.625, I: -7 },
    ])
  })
})
