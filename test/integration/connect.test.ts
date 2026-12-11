import { expect, it } from 'vitest'
import { Db2AuthenticationError, Db2ReplyError, connect } from '../../src'
import type { ConnectOptions } from '../../src'
import { describeWithProfile, findDb2Server, getDb2Server } from './harness/server'
import type { Db2Profile } from './harness/server'

// The connect handshake against a real Db2: both security mechanisms, TLS,
// and the errors for bad credentials and a missing database (#30, #18).

function options(profile: Db2Profile, extra: Partial<ConnectOptions> = {}): ConnectOptions {
  const s = getDb2Server(profile)
  return {
    host: s.host,
    port: s.port,
    database: s.database,
    user: s.user,
    password: s.password,
    trace: false,
    ...extra,
  }
}

function tlsOptions(profile: Db2Profile, extra: Partial<ConnectOptions> = {}): ConnectOptions {
  const { tls } = getDb2Server(profile)
  return options(profile, {
    port: tls!.port,
    ssl: { ca: tls!.ca, servername: tls!.servername },
    ...extra,
  })
}

async function connectAndClose(opts: ConnectOptions) {
  const conn = await connect(opts)
  const server = conn.server
  await conn.close()
  expect(conn.closed).toBe(true)
  return server
}

describeWithProfile('default')('connect (AUTHENTICATION=SERVER)', () => {
  it('connects with USRIDPWD and reports the server', async () => {
    const server = await connectAndClose(options('default', { securityMechanism: 'USRIDPWD' }))
    expect(server.product).toBe('LUW')
    expect(server.version).toMatch(/^11\.5\.\d+$/)
    expect(server.typdefnam).toBe('QTDSQLX86')
    expect(server.ccsids).toMatchObject({ sbc: 1208, dbc: 1200, mbc: 1208 })
  })

  it('falls back from EUSRIDPWD in auto mode', async () => {
    await connectAndClose(options('default'))
  })

  it('refuses EUSRIDPWD when the caller insists on it', async () => {
    await expect(
      connect(options('default', { securityMechanism: 'EUSRIDPWD' })),
    ).rejects.toMatchObject({
      code: 'SECMEC_NOT_SUPPORTED',
    })
  })

  it('accepts a connection string', async () => {
    const o = options('default')
    const conn = await connect(
      `DATABASE=${o.database};HOSTNAME=${o.host};PORT=${o.port};UID=${o.user};PWD={${o.password}}`,
    )
    expect(conn.server.productId).toMatch(/^SQL/)
    await conn.close()
  })

  it('rejects a wrong password', async () => {
    const err = await connect(options('default', { password: 'wrong-password' })).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(Db2AuthenticationError)
    expect(err).toMatchObject({ code: 'PASSWORD_INVALID' })
  })

  it('rejects a database that does not exist', async () => {
    const err = await connect(options('default', { database: 'NODB' })).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Db2ReplyError)
    expect(err).toMatchObject({ reply: 'RDBNFNRM' })
  })

  it.skipIf(!findDb2Server('default')?.tls)('connects over TLS', async () => {
    await connectAndClose(tlsOptions('default'))
  })

  it.skipIf(!findDb2Server('default')?.tls)(
    'rejects an untrusted certificate by default',
    async () => {
      await expect(connect(tlsOptions('default', { ssl: true }))).rejects.toMatchObject({
        code: 'CONNECT_FAILED',
      })
    },
  )
})

describeWithProfile('encrypt')('connect (AUTHENTICATION=SERVER_ENCRYPT)', () => {
  it('connects with encrypted credentials (EUSRIDPWD)', async () => {
    await connectAndClose(options('encrypt', { securityMechanism: 'EUSRIDPWD' }))
  })

  it('uses EUSRIDPWD with AES in auto mode', async () => {
    const lines: string[] = []
    await connectAndClose(options('encrypt', { trace: (line) => void lines.push(line) }))
    // Db2 takes AES with SERVER_ENCRYPT, so auto needs no second ACCSEC.
    expect(lines.join('\n')).not.toMatch(/refused the security mechanism/)
  })

  it('connects with AES and with DES when asked for each', async () => {
    await connectAndClose(options('encrypt', { encryptionAlgorithm: 'AES' }))
    await connectAndClose(
      options('encrypt', { securityMechanism: 'EUSRIDPWD', encryptionAlgorithm: 'DES' }),
    )
  })

  it('rejects a wrong password sent encrypted', async () => {
    await expect(connect(options('encrypt', { password: 'wrong-password' }))).rejects.toMatchObject(
      {
        code: 'PASSWORD_INVALID',
      },
    )
  })

  it('switches to EUSRIDPWD in auto mode over TLS when clear text is refused', async () => {
    if (!findDb2Server('encrypt')?.tls) return
    await connectAndClose(tlsOptions('encrypt'))
  })
})
