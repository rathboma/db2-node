import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { normalizeOptions, parseConnectionString } from '../../../src/session'

const base = { host: 'db.example', database: 'TESTDB', user: 'u', password: 's3cret' }

describe('normalizeOptions', () => {
  it('fills in defaults', () => {
    const o = normalizeOptions(base)
    expect(o).toMatchObject({
      host: 'db.example',
      port: 50000,
      ssl: false,
      securityMechanism: 'auto',
      connectTimeout: 30000,
      applicationName: 'db2-node',
    })
    expect(o.password).toBe('s3cret')
  })

  it('keeps the password out of logs, JSON and toString', () => {
    const o = normalizeOptions(base)
    expect(JSON.stringify(o)).not.toContain('s3cret')
    expect(inspect(o)).not.toContain('s3cret')
    expect(String(o)).toBe('db2://u:***@db.example:50000/TESTDB')
    expect(String(normalizeOptions({ ...base, ssl: true }))).toContain('(TLS)')
  })

  it('keeps TLS key material out of logs but usable', () => {
    const o = normalizeOptions({
      ...base,
      ssl: { passphrase: 'keypass', key: 'PRIVATE', ca: 'CA' },
    })
    expect(inspect(o)).not.toMatch(/keypass|PRIVATE/)
    expect(JSON.stringify(o)).not.toMatch(/keypass|PRIVATE|s3cret/)
    expect(inspect(o)).toContain('CA')
    expect(o.ssl).toMatchObject({ passphrase: 'keypass', key: 'PRIVATE' })
    expect({ ...o }.password).toBe('s3cret')
  })

  it('turns ssl: true into empty TLS settings', () => {
    expect(normalizeOptions({ ...base, ssl: true }).ssl).toEqual({})
    expect(normalizeOptions({ ...base, ssl: { rejectUnauthorized: false } }).ssl).toEqual({
      rejectUnauthorized: false,
    })
  })

  it.each([
    [{ host: '' }, /host/],
    [{ database: undefined }, /database/],
    [{ user: 3 }, /user/],
    [{ password: undefined }, /password/],
    [{ port: 0 }, /port/],
    [{ port: 1.5 }, /port/],
    [{ connectTimeout: -1 }, /connectTimeout/],
    [{ securityMechanism: 'KERBEROS' }, /securityMechanism/],
    [{ ssl: 'yes' }, /ssl/],
    [{ database: 'D'.repeat(256) }, /database/],
  ])('rejects %o', (bad, message) => {
    expect(() => normalizeOptions({ ...base, ...(bad as object) } as typeof base)).toThrow(message)
  })

  it('never echoes the password in errors', () => {
    expect(() => normalizeOptions({ ...base, port: -1 })).not.toThrow(/s3cret/)
  })
})

describe('parseConnectionString', () => {
  it('reads CLI keywords, case-insensitively', () => {
    expect(
      parseConnectionString(
        'Database=TESTDB; hostname = db.example ;PORT=50001;UID=db2inst1;PWD=pw;Protocol=TCPIP;SECURITY=SSL',
      ),
    ).toEqual({
      database: 'TESTDB',
      host: 'db.example',
      port: 50001,
      user: 'db2inst1',
      password: 'pw',
      ssl: true,
    })
  })

  it('produces the same options as the object form', () => {
    const fromString = normalizeOptions(
      parseConnectionString('DATABASE=TESTDB;HOSTNAME=db.example;UID=u;PWD=s3cret'),
    )
    expect(fromString).toEqual(normalizeOptions(base))
    expect(fromString.password).toBe('s3cret')
  })

  it('allows ; and = inside braces', () => {
    expect(parseConnectionString('PWD={a;b=c};UID=u').password).toBe('a;b=c')
  })

  it('maps AUTHENTICATION, CONNECTTIMEOUT and SSLServerCertificate', () => {
    expect(
      parseConnectionString(
        'AUTHENTICATION=SERVER_ENCRYPT;CONNECTTIMEOUT=5;SSLServerCertificate=/tmp/ca.pem;APPNAME=bks',
      ),
    ).toEqual({
      securityMechanism: 'EUSRIDPWD',
      connectTimeout: 5000,
      sslServerCertificate: '/tmp/ca.pem',
      ssl: true,
      applicationName: 'bks',
    })
    expect(parseConnectionString('AUTHENTICATION=server').securityMechanism).toBe('USRIDPWD')
  })

  it.each([
    ['DATABSE=X', /unknown connection string keyword DATABSE/],
    ['PORT=abc', /PORT/],
    ['PROTOCOL=IPC', /PROTOCOL/],
    ['SECURITY=NONE', /SECURITY/],
    ['AUTHENTICATION=KERBEROS', /AUTHENTICATION/],
    ['PWD={abc', /unclosed/],
    ['PWD={a}b', /after "}"/],
    ['=x', /without a keyword/],
  ])('rejects %s', (text, message) => {
    expect(() => parseConnectionString(text)).toThrow(message)
  })

  it('keeps spaces in passwords and refuses repeated keywords', () => {
    expect(parseConnectionString('PWD= pw ;UID= u ')).toEqual({ password: ' pw ', user: 'u' })
    expect(() => parseConnectionString('UID=a;uid=b')).toThrow(/twice/)
  })

  it('does not echo password text in errors', () => {
    expect(() => parseConnectionString('UID=u;PWD=sec;ret=xx')).toThrow(/at position 14/)
    expect(() => parseConnectionString('UID=u;PWD=sec;ret=xx')).not.toThrow(/ret/)
    expect(() => parseConnectionString('PWD=abc;def;UID=u')).toThrow(/position 8/)
    expect(() => parseConnectionString('PWD=abc;def;UID=u')).not.toThrow(/def/)
  })

  it('ignores empty parts', () => {
    expect(parseConnectionString(';;UID=u;;')).toEqual({ user: 'u' })
  })
})
