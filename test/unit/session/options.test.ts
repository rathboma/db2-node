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
      encryptionAlgorithm: 'auto',
      connectTimeout: 30000,
      applicationName: 'better-db2',
    })
    expect(o.password).toBe('s3cret')
    expect(o.types).toEqual({})
  })

  it('keeps the type mapping', () => {
    expect(normalizeOptions({ ...base, types: { bigint: 'bigint' } }).types).toEqual({
      bigint: 'bigint',
    })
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
    expect(parseConnectionString('AUTHENTICATION=SERVER_ENCRYPT_AES')).toEqual({
      securityMechanism: 'EUSRIDPWD',
      encryptionAlgorithm: 'AES',
    })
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

  it('maps transaction settings, special registers and client info', () => {
    expect(
      parseConnectionString(
        'AUTOCOMMIT=0;TXNISOLATION=8;CURRENTSCHEMA=app;CURRENTFUNCTIONPATH=SYSIBM, "My""Fns",x;' +
          'CLIENTUSERID=alice;CLIENTWRKSTNNAME=ws1;CLIENTAPPLNAME=bks',
      ),
    ).toEqual({
      autocommit: false,
      isolation: 'RR',
      currentSchema: 'APP',
      currentPath: ['SYSIBM', 'My"Fns', 'X'],
      clientInfo: { user: 'alice', workstation: 'ws1', application: 'bks' },
    })
    expect(parseConnectionString('CURRENTSCHEMA="MixedCase"').currentSchema).toBe('MixedCase')
    expect(parseConnectionString('TXNISOLATION=1;AUTOCOMMIT=1')).toEqual({
      isolation: 'UR',
      autocommit: true,
    })
  })

  it.each([
    ['AUTOCOMMIT=yes', /AUTOCOMMIT/],
    ['TXNISOLATION=32', /TXNISOLATION/],
    ['CURRENTSCHEMA=a"b', /CURRENTSCHEMA/],
    ['CURRENTFUNCTIONPATH=A,,B', /CURRENTFUNCTIONPATH/],
  ])('rejects setting %s', (text, message) => {
    expect(() => parseConnectionString(text)).toThrow(message)
  })

  it('ignores empty parts', () => {
    expect(parseConnectionString(';;UID=u;;')).toEqual({ user: 'u' })
  })
})

describe('normalizeOptions session settings', () => {
  const base = { host: 'h', database: 'd', user: 'u', password: 'p' }

  it('defaults to autocommit on, CS and no special registers', () => {
    expect(normalizeOptions(base)).toMatchObject({
      autocommit: true,
      isolation: 'CS',
      currentSchema: undefined,
      currentPath: undefined,
      clientInfo: undefined,
      packageCollection: 'NULLID',
    })
  })

  it('checks the encryption algorithm', () => {
    expect(normalizeOptions({ ...base, encryptionAlgorithm: 'DES' }).encryptionAlgorithm).toBe(
      'DES',
    )
    expect(() =>
      normalizeOptions({ ...base, encryptionAlgorithm: 'aes' as unknown as 'AES' }),
    ).toThrow(/encryptionAlgorithm must be one of auto, AES, DES/)
    expect(() =>
      normalizeOptions({ ...base, securityMechanism: 'USRIDPWD', encryptionAlgorithm: 'AES' }),
    ).toThrow(/needs securityMechanism EUSRIDPWD/)
  })

  it('takes another package collection, from options or CURRENTPACKAGESET', () => {
    expect(normalizeOptions({ ...base, packageCollection: 'MYCOLL' }).packageCollection).toBe(
      'MYCOLL',
    )
    expect(parseConnectionString('CURRENTPACKAGESET=drda1').packageCollection).toBe('DRDA1')
    expect(() => normalizeOptions({ ...base, packageCollection: '' })).toThrow(TypeError)
    expect(() => normalizeOptions({ ...base, packageCollection: 'X'.repeat(19) })).toThrow(
      RangeError,
    )
  })

  it('keeps settings that are given and copies the path', () => {
    const path = ['A', 'B']
    const o = normalizeOptions({
      ...base,
      autocommit: false,
      isolation: 'UR',
      currentSchema: 'App',
      currentPath: path,
      clientInfo: { user: 'x' },
    })
    expect(o).toMatchObject({ autocommit: false, isolation: 'UR', currentSchema: 'App' })
    expect(o.currentPath).toEqual(path)
    expect(o.currentPath).not.toBe(path)
    expect(o.clientInfo).toEqual({ user: 'x', workstation: undefined, application: undefined })
  })

  it.each([
    [{ autocommit: 'no' }, /autocommit/],
    [{ isolation: 'NC' }, /isolation/],
    [{ currentSchema: 5 }, /currentSchema/],
    [{ currentSchema: '' }, /currentSchema/],
    [{ currentPath: [] }, /currentPath/],
    [{ currentPath: 'A' }, /currentPath/],
    [{ currentPath: ['A', ''] }, /currentPath/],
    [{ clientInfo: 'x' }, /clientInfo/],
    [{ clientInfo: { user: 1 } }, /clientInfo.user/],
    [{ types: { bigint: 'long' } }, /types.bigint must be one of/],
    [{ types: { lobs: 'stream' } }, /types.lobs is not a type option/],
  ])('rejects %o', (extra, message) => {
    expect(() => normalizeOptions({ ...base, ...(extra as object) })).toThrow(message)
  })
})
