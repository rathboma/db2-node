import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DB2_PORT,
  parseTestUrl,
  requestedProfiles,
  urlVariable,
} from '../../integration/harness/config'

describe('parseTestUrl', () => {
  it('reads user, password, host, port and database', () => {
    expect(parseTestUrl('db2://db2inst1:p%40ss@db.example:50010/TESTDB', 'default')).toEqual({
      profile: 'default',
      host: 'db.example',
      port: 50010,
      database: 'TESTDB',
      user: 'db2inst1',
      password: 'p@ss',
    })
  })

  it('defaults the port and accepts IPv6 hosts', () => {
    const server = parseTestUrl('db2://u:p@[::1]/DB', 'default')
    expect(server.host).toBe('::1')
    expect(server.port).toBe(DB2_PORT)
  })

  it('reads the TLS port, CA file and servername', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'db2node-'))
    const ca = path.join(dir, 'ca.pem')
    writeFileSync(ca, 'PEM')
    const url = `db2://u:p@h:1/DB?tlsPort=50001&tlsCa=${encodeURIComponent(ca)}&servername=db2`
    expect(parseTestUrl(url, 'encrypt').tls).toEqual({ port: 50001, ca: 'PEM', servername: 'db2' })
  })

  it('names the variable in errors', () => {
    expect(() => parseTestUrl('postgres://u:p@h/DB', 'encrypt')).toThrow(/DB2_TEST_URL_ENCRYPT/)
    expect(() => parseTestUrl('not a url', 'default')).toThrow(/DB2_TEST_URL is not a URL/)
    expect(() => parseTestUrl('db2://h:1/DB', 'default')).toThrow(/user, host and database/)
  })
})

describe('requestedProfiles', () => {
  it('defaults to the default profile', () => {
    expect(requestedProfiles({})).toEqual(['default'])
  })

  it('reads a comma separated list without duplicates', () => {
    expect(requestedProfiles({ DB2_TEST_PROFILES: 'default, encrypt,default' })).toEqual([
      'default',
      'encrypt',
    ])
  })

  it('rejects unknown profiles', () => {
    expect(() => requestedProfiles({ DB2_TEST_PROFILES: 'tls' })).toThrow(/unknown profile "tls"/)
  })
})

describe('urlVariable', () => {
  it('names the override variable per profile', () => {
    expect(urlVariable('default')).toBe('DB2_TEST_URL')
    expect(urlVariable('encrypt')).toBe('DB2_TEST_URL_ENCRYPT')
  })
})
