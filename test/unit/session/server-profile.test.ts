import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../src/encoding'
import { buildServerProfile, classIsLittleEndian, productVersion } from '../../../src/session'
import { newCorrelationToken } from '../../../src/session/correlation-token'

describe('server profile', () => {
  it('reads versions from product ids', () => {
    expect(productVersion('SQL11058')).toBe('11.5.8')
    expect(productVersion('SQL12010')).toBe('12.1.0')
    expect(productVersion('DSN12015')).toBe('12.1.5')
    expect(productVersion('odd')).toBe('odd')
  })

  it('knows the product family and byte order', () => {
    const attrs = {
      extnam: undefined,
      srvnam: undefined,
      srvclsnm: undefined,
      srvrlslv: undefined,
      managers: new Map(),
    }
    const reply = {
      svrcod: 0,
      prdid: 'DSN12015',
      typdefnam: 'QTDSQL370',
      typdefovr: {},
      crrtkn: undefined,
      rdbinttkn: undefined,
      pkgdftcst: undefined,
      usrid: undefined,
    }
    expect(buildServerProfile(attrs, reply, 500, 'TESTDB')).toMatchObject({
      product: 'ZOS',
      littleEndian: false,
      hexFloat: true,
      version: '12.1.5',
    })
  })
})

describe('classIsLittleEndian', () => {
  it.each([
    ['QDB2/LINUXX8664', true],
    ['QDB2/NT64', true],
    ['QDB2/LINUXPPC64LE', true],
    ['QDB2/AIX64', false],
    ['QDB2/LINUXZ64', false],
    ['QDB2', false],
  ])('%s is little-endian: %s', (cls, little) => {
    expect(classIsLittleEndian(cls)).toBe(little)
  })
})

describe('correlation token', () => {
  it('is NETID.LU plus a 6-byte instance, starting with a letter', () => {
    const codec = getCodec(500)
    const token = newCorrelationToken(codec)
    expect(token).toHaveLength(19)
    const text = codec.decode(token.subarray(0, 13))
    expect(text).toMatch(/^[G-V][0-9A-F]{7}\.[0-9A-F]{4}$/)
    expect(newCorrelationToken(codec)).not.toEqual(token)
  })
})
