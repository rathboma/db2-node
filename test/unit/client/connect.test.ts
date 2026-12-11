import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Db2AuthenticationError, connect } from '../../../src'
import { FIXTURES_DIR } from '../../helpers/hex-fixtures'
import { loadRoundTrips } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'

const certFile = path.join(FIXTURES_DIR, 'tls/localhost.crt')
const cert = readFileSync(certFile)
const key = readFileSync(path.join(FIXTURES_DIR, 'tls/localhost.key'))
const servers: net.Server[] = []

afterEach(() => {
  for (const s of servers.splice(0)) s.close()
})

/** A TCP (or TLS) server that answers each chunk the client writes with the next round trip. */
async function replayServer(trips: RoundTrip[], secure = false): Promise<number> {
  const onSocket = (socket: net.Socket) => {
    let next = 0
    socket.on('data', () => {
      for (const reply of trips[next++]?.replies ?? []) socket.write(reply)
    })
    socket.on('error', () => {})
  }
  const server = secure ? tls.createServer({ cert, key }, onSocket) : net.createServer(onSocket)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

const base = {
  host: '127.0.0.1',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  trace: false,
}

describe('connect', () => {
  it('connects over TCP and reports the server', async () => {
    const port = await replayServer(loadRoundTrips('session/connect-usridpwd.hex'))
    const conn = await connect({ ...base, port, securityMechanism: 'USRIDPWD' })
    expect(conn.server.version).toBe('11.5.8')
    expect(conn.closed).toBe(false)
    await conn.close()
    expect(conn.closed).toBe(true)
  })

  it('accepts a connection string with a server certificate file', async () => {
    const port = await replayServer(loadRoundTrips('session/connect-usridpwd.hex'), true)
    const conn = await connect(
      `DATABASE=TESTDB;HOSTNAME=localhost;PORT=${port};UID=db2inst1;PWD=password;SECURITY=SSL;SSLServerCertificate=${certFile}`,
    )
    expect(conn.server.productId).toBe('SQL11058')
    await conn.close()
  })

  it('rejects an untrusted certificate by default', async () => {
    const port = await replayServer([], true)
    await expect(connect({ ...base, host: 'localhost', port, ssl: true })).rejects.toMatchObject({
      code: 'CONNECT_FAILED',
    })
  })

  it('reports bad credentials', async () => {
    const port = await replayServer(loadRoundTrips('session/bad-password.hex'))
    await expect(
      connect({ ...base, port, password: 'wrong', securityMechanism: 'USRIDPWD' }),
    ).rejects.toBeInstanceOf(Db2AuthenticationError)
  })

  it('does not expose the session', async () => {
    const port = await replayServer(loadRoundTrips('session/connect-usridpwd.hex'))
    const conn = await connect({ ...base, port, securityMechanism: 'USRIDPWD' })
    expect(Object.keys(conn)).toEqual([])
    expect('session' in conn).toBe(false)
    await conn.close()
  })

  it('reports a missing certificate file as a connection error', async () => {
    await expect(connect('HOSTNAME=x;SSLServerCertificate=/nonexistent.pem')).rejects.toMatchObject(
      {
        code: 'CONNECT_FAILED',
      },
    )
  })

  it('validates options before connecting', async () => {
    await expect(connect({ ...base, port: 70000 })).rejects.toThrow(RangeError)
    await expect(connect('NOPE=1')).rejects.toThrow(/unknown connection string keyword/)
  })
})
