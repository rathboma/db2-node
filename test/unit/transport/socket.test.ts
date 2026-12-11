import { readFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import { Db2ConnectionError } from '../../../src/errors'
import { connectSocket } from '../../../src/transport'
import type { StreamTransport } from '../../../src/transport'
import { ddm, dss, hex } from '../../helpers/ddm-build'
import { FIXTURES_DIR } from '../../helpers/hex-fixtures'

const cert = readFileSync(path.join(FIXTURES_DIR, 'tls/localhost.crt'))
const key = readFileSync(path.join(FIXTURES_DIR, 'tls/localhost.key'))
const request = dss(ddm(0x1041, ddm(0x115e, hex('84 82'))), { correlationId: 1 })
const reply = dss(ddm(0x1443, ddm(0x116d, hex('e2 e5'))), { type: 2, correlationId: 1 })

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

/** A server that answers the first `request.length` bytes with `reply`, in two pieces. */
function echoServer(server: net.Server): Promise<number> {
  const event = server instanceof tls.Server ? 'secureConnection' : 'connection'
  server.on(event, (socket: net.Socket) => {
    let got = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      got = Buffer.concat([got, chunk])
      if (got.length >= request.length) {
        socket.write(reply.subarray(0, 5))
        setTimeout(() => socket.write(reply.subarray(5)), 5)
      }
    })
    socket.on('error', () => {})
  })
  return listen(server)
}

function listen(server: net.Server): Promise<number> {
  cleanup.push(() => new Promise((r) => server.close(r)))
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port))
  })
}

async function roundTrip(transport: StreamTransport) {
  cleanup.push(() => transport.close())
  await transport.write(request)
  expect(await transport.readFrame()).toEqual(reply)
}

describe('connectSocket', () => {
  it('exchanges frames over TCP', async () => {
    const port = await echoServer(net.createServer())
    await roundTrip(await connectSocket({ host: '127.0.0.1', port, trace: false }))
  })

  it('exchanges frames over TLS with a trusted CA', async () => {
    const port = await echoServer(tls.createServer({ cert, key }))
    const transport = await connectSocket({
      host: 'localhost',
      port,
      ssl: { ca: cert },
      trace: false,
    })
    await roundTrip(transport)
  })

  it('rejects an untrusted TLS certificate by default', async () => {
    const port = await echoServer(tls.createServer({ cert, key }))
    const err = (await connectSocket({ host: 'localhost', port, ssl: true, trace: false }).catch(
      (e: unknown) => e,
    )) as Db2ConnectionError
    expect(err).toBeInstanceOf(Db2ConnectionError)
    expect(err.code).toBe('CONNECT_FAILED')
    expect(err.syscallCode).toBe('DEPTH_ZERO_SELF_SIGNED_CERT')
  })

  it('accepts an untrusted certificate with rejectUnauthorized: false', async () => {
    const port = await echoServer(tls.createServer({ cert, key }))
    const ssl = { rejectUnauthorized: false }
    await roundTrip(await connectSocket({ host: '127.0.0.1', port, ssl, trace: false }))
  })

  it('reports a refused connection', async () => {
    const server = net.createServer()
    const port = await listen(server)
    await new Promise((r) => server.close(r))
    cleanup.pop()
    const err = (await connectSocket({ host: '127.0.0.1', port, trace: false }).catch(
      (e: unknown) => e,
    )) as Db2ConnectionError
    expect(err.code).toBe('CONNECT_FAILED')
    expect(err.syscallCode).toBe('ECONNREFUSED')
  })

  it('times out when the TLS handshake never finishes', async () => {
    const sockets: net.Socket[] = []
    const silent = net.createServer((s) => sockets.push(s.on('error', () => {})))
    const port = await listen(silent)
    cleanup.push(() => sockets.forEach((s) => s.destroy()))
    const started = Date.now()
    const err = (await connectSocket({
      host: '127.0.0.1',
      port,
      ssl: true,
      connectTimeout: 100,
      trace: false,
    }).catch((e: unknown) => e)) as Db2ConnectionError
    expect(err.code).toBe('CONNECT_TIMEOUT')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('traces the connect and every frame', async () => {
    const port = await echoServer(net.createServer())
    const lines: string[] = []
    const transport = await connectSocket({ host: '127.0.0.1', port, trace: (l) => lines.push(l) })
    await roundTrip(transport)
    expect(lines[0]).toBe(`better-db2 #1 -- connected to 127.0.0.1:${port}`)
    expect(lines.filter((l) => l.startsWith('better-db2')).slice(1)).toEqual([
      `better-db2 #2 >> send ${request.length} bytes`,
      `better-db2 #3 << recv ${reply.length} bytes`,
    ])
  })

  it('reports the server closing the connection', async () => {
    const port = await listen(net.createServer((s) => s.end()))
    const transport = await connectSocket({ host: '127.0.0.1', port, trace: false })
    cleanup.push(() => transport.close())
    const err = (await transport.readFrame().catch((e: unknown) => e)) as Db2ConnectionError
    expect(err.code).toBe('CLOSED_BY_SERVER')
  })

  it('reports an invalid port as a connection error', async () => {
    const err = (await connectSocket({ host: '127.0.0.1', port: 70000, trace: false }).catch(
      (e: unknown) => e,
    )) as Db2ConnectionError
    expect(err).toBeInstanceOf(Db2ConnectionError)
    expect(err.code).toBe('CONNECT_FAILED')
  })

  it('stops connecting when the signal aborts', async () => {
    const sockets: net.Socket[] = []
    const port = await listen(net.createServer((s) => sockets.push(s.on('error', () => {}))))
    cleanup.push(() => sockets.forEach((s) => s.destroy()))
    const controller = new AbortController()
    const pending = connectSocket({
      host: '127.0.0.1',
      port,
      ssl: true,
      trace: false,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 20)
    const err = (await pending.catch((e: unknown) => e)) as Db2ConnectionError
    expect(err.code).toBe('CONNECT_ABORTED')
  })
})
