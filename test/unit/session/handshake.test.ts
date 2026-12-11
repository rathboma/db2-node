import { describe, expect, it } from 'vitest'
import { Db2AuthenticationError, Db2ReplyError } from '../../../src/errors'
import { getCodec } from '../../../src/encoding'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
import type { ConnectOptions } from '../../../src/session'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'

const base: ConnectOptions = {
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  trace: false,
}

async function run(fixture: string, extra: Partial<ConnectOptions> = {}) {
  const server = scriptedServer(loadRoundTrips(`session/${fixture}.hex`))
  const opening = Session.open(server.transport, normalizeOptions({ ...base, ...extra }))
  return { server, opening }
}

function sentParams(bytes: Buffer, command: number) {
  const dss = decodeDssFrames(bytes).find(
    (d) => readDdmObjects(d.payload)[0]!.codePoint === command,
  )!
  return readDdmObjects(readDdmObjects(dss.payload)[0]!.data)
}

describe('connect handshake against recorded Db2 11.5 replies', () => {
  it('connects with USRIDPWD and builds the server profile', async () => {
    const { server, opening } = await run('connect-usridpwd', { securityMechanism: 'USRIDPWD' })
    const session = await opening
    expect(server.done()).toBe(true)
    expect(session.state).toBe('ready')
    expect(session.server).toMatchObject({
      productId: 'SQL11058',
      product: 'LUW',
      version: '11.5.8',
      serverClass: 'QDB2/LINUXX8664',
      serverName: 'db2inst1',
      typdefnam: 'QTDSQLX86',
      littleEndian: true,
      ccsids: { sbc: 1208, dbc: 1200, mbc: 1208 },
      // Db2 LUW answers UNICODEMGR with level 0, so DDM strings stay EBCDIC.
      ddmCcsid: 500,
    })
    expect(session.server.managers.get(CP.SQLAM)).toBe(10)
    expect(session.server.interruptToken).toBeDefined()
  })

  it('sends the user id in EBCDIC and the password only in SECCHK', async () => {
    const { server, opening } = await run('connect-usridpwd', { securityMechanism: 'USRIDPWD' })
    await opening
    const secchk = sentParams(server.sent[1]!, CP.SECCHK)
    const ebcdic = getCodec(500)
    const user = secchk.find((p) => p.codePoint === CP.USRID)!
    expect(Buffer.from(user.data)).toEqual(ebcdic.encode('db2inst1'))
    const password = secchk.find((p) => p.codePoint === CP.PASSWORD)!
    expect(Buffer.from(password.data)).toEqual(ebcdic.encode('password'))
    for (const [i, bytes] of server.sent.entries()) {
      if (i !== 1) expect(bytes.includes(ebcdic.encode('password'))).toBe(false)
    }
  })

  it('falls back from EUSRIDPWD to USRIDPWD when the server lists only USRIDPWD', async () => {
    const { server, opening } = await run('connect-auto-fallback')
    const session = await opening
    expect(server.done()).toBe(true)
    expect(session.server.productId).toBe('SQL11058')
    // auto proposed EUSRIDPWD with AES first: a 64-byte key and ENCALG 2.
    const accsec = sentParams(server.sent[0]!, CP.ACCSEC)
    expect(accsec.find((p) => p.codePoint === CP.SECTKN)?.data.length).toBe(64)
    expect(accsec.find((p) => p.codePoint === CP.ENCALG)?.data).toEqual(Buffer.from([0, 2]))
  })

  it('connects with EUSRIDPWD and DES and sends no clear-text credentials', async () => {
    const { server, opening } = await run('encrypt-eusridpwd', {
      securityMechanism: 'EUSRIDPWD',
      encryptionAlgorithm: 'DES',
    })
    await opening
    // DES is what servers assume, so ACCSEC names no ENCALG.
    const accsec = sentParams(server.sent[0]!, CP.ACCSEC)
    expect(accsec.find((p) => p.codePoint === CP.SECTKN)?.data.length).toBe(32)
    expect(accsec.some((p) => p.codePoint === CP.ENCALG)).toBe(false)
    const secchk = sentParams(server.sent[1]!, CP.SECCHK)
    expect(secchk.map((p) => p.codePoint)).toEqual([CP.SECMEC, CP.RDBNAM, CP.SECTKN, CP.SECTKN])
    // DES-CBC with PKCS#5 padding: 8 bytes of user id become 16 bytes.
    expect(secchk[2]!.data.length).toBe(16)
  })

  it('connects with EUSRIDPWD and AES by default', async () => {
    const { server, opening } = await run('encrypt-aes')
    const session = await opening
    expect(server.done()).toBe(true)
    expect(session.server.productId).toBe('SQL11058')
    const accsec = sentParams(server.sent[0]!, CP.ACCSEC)
    expect(accsec.find((p) => p.codePoint === CP.SECTKN)?.data.length).toBe(64)
    expect(accsec.find((p) => p.codePoint === CP.ENCALG)?.data).toEqual(Buffer.from([0, 2]))
    const secchk = sentParams(server.sent[1]!, CP.SECCHK)
    expect(secchk.map((p) => p.codePoint)).toEqual([CP.SECMEC, CP.RDBNAM, CP.SECTKN, CP.SECTKN])
    // AES-CBC with PKCS#7 padding: 8 bytes of user id become 16 bytes.
    expect(secchk[2]!.data.length).toBe(16)
    const ebcdic = getCodec(500)
    for (const bytes of server.sent) {
      expect(bytes.includes(ebcdic.encode('password'))).toBe(false)
      expect(bytes.includes(ebcdic.encode('db2inst1'))).toBe(false)
    }
  })

  it('does not fall back when the caller chose the mechanism', async () => {
    const { opening } = await run('encrypt-refuses-usridpwd', { securityMechanism: 'USRIDPWD' })
    const err = await opening.catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Db2AuthenticationError)
    expect(err).toMatchObject({ code: 'SECMEC_NOT_SUPPORTED' })
    expect((err as Error).message).toContain('EUSRIDPWD (9)')
  })

  it('reports a wrong password with its security check code', async () => {
    const { server, opening } = await run('bad-password', { securityMechanism: 'USRIDPWD' })
    await expect(opening).rejects.toMatchObject({
      name: 'Db2AuthenticationError',
      code: 'PASSWORD_INVALID',
      secchkcd: 0x0f,
    })
    expect(server.transport.closed).toBe(true)
  })

  it('reports a missing database', async () => {
    const { opening } = await run('database-not-found', {
      securityMechanism: 'USRIDPWD',
      database: 'NODB',
    })
    const err = await opening.catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Db2ReplyError)
    expect(err).toMatchObject({ reply: 'RDBNFNRM', codePoint: CP.RDBNFNRM, severity: 8 })
    expect((err as Error).message).toMatch(/NODB/)
  })
})
