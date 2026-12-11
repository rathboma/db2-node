import { describe, expect, it } from 'vitest'
import { Db2ConnectionError, Db2ProtocolError } from '../../../src/errors'
import { createMemoryTransport } from '../../../src/transport'
import { ddm, dss, hex } from '../../helpers/ddm-build'

const frame = (corr: number) =>
  dss(ddm(0x1443, ddm(0x115e, hex('84 82'))), { type: 2, correlationId: corr })

describe('StreamTransport', () => {
  it('reads frames in order, including ones that arrived before the read', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    peer.send(Buffer.concat([frame(1), frame(2)]))
    expect(await transport.readFrame()).toEqual(frame(1))
    const pending = transport.readFrame()
    expect(await pending).toEqual(frame(2))
    const later = transport.readFrame()
    peer.send(frame(3).subarray(0, 4))
    peer.send(frame(3).subarray(4))
    expect(await later).toEqual(frame(3))
  })

  it('writes whole frames to the peer', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    await transport.write(Buffer.concat([frame(1), frame(2)]))
    expect(peer.sent).toEqual(Buffer.concat([frame(1), frame(2)]))
  })

  it('refuses to write a partial frame', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    await expect(transport.write(frame(1).subarray(0, 8))).rejects.toThrow(Db2ProtocolError)
    await expect(transport.write(hex('01 02 03 04 05 06'))).rejects.toThrow(Db2ProtocolError)
    expect(peer.writes).toHaveLength(0)
  })

  it('traces whole frames even when the socket delivers them in pieces', async () => {
    const lines: string[] = []
    const { transport, peer } = createMemoryTransport({ trace: (l) => lines.push(l) })
    const f = frame(7)
    for (const b of f) peer.send(Buffer.from([b]))
    await transport.readFrame()
    await transport.write(frame(1))
    expect(lines.filter((l) => l.startsWith('better-db2'))).toEqual([
      `better-db2 #1 << recv ${f.length} bytes`,
      `better-db2 #2 >> send ${f.length} bytes`,
    ])
    expect(lines.join('\n')).toContain('RPYDSS corr=7')
  })

  it('returns buffered frames before reporting that the server closed', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    peer.send(frame(1))
    peer.end()
    expect(await transport.readFrame()).toEqual(frame(1))
    const err = await transport.readFrame().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Db2ConnectionError)
    expect((err as Db2ConnectionError).code).toBe('CLOSED_BY_SERVER')
    expect(transport.closed).toBe(true)
    await expect(transport.write(frame(1))).rejects.toThrow(/closed/)
  })

  it('reports a frame cut off by the server closing as a protocol error', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    const read = transport.readFrame()
    peer.send(frame(1).subarray(0, 9))
    peer.end()
    await expect(read).rejects.toThrow(/inside a DSS/)
  })

  it('fails pending reads on a socket error', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    const read = transport.readFrame()
    const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    peer.fail(cause)
    const err = (await read.catch((e: unknown) => e)) as Db2ConnectionError
    expect(err.code).toBe('SOCKET_ERROR')
    expect(err.syscallCode).toBe('ECONNRESET')
    expect(err.cause).toBe(cause)
  })

  it('fails and drops the connection when the server sends bytes that are not a DSS', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    const read = transport.readFrame()
    peer.send(hex('48 54 54 50 2f 31'))
    await expect(read).rejects.toThrow(Db2ProtocolError)
    await expect(transport.readFrame()).rejects.toThrow(Db2ProtocolError)
  })

  it('close() ends the connection and rejects pending reads', async () => {
    const { transport } = createMemoryTransport({ trace: false })
    const read = transport.readFrame()
    await transport.close()
    const err = (await read.catch((e: unknown) => e)) as Db2ConnectionError
    expect(err.code).toBe('CLOSED')
    await expect(transport.close()).resolves.toBeUndefined()
    await expect(transport.write(frame(1))).rejects.toThrow(Db2ConnectionError)
  })

  it('destroy(error) fails reads with that error', async () => {
    const { transport } = createMemoryTransport({ trace: false })
    const read = transport.readFrame()
    const reason = new Error('cancelled')
    transport.destroy(reason)
    await expect(read).rejects.toBe(reason)
  })

  it('iterates frames until the server closes', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    peer.send(Buffer.concat([frame(1), frame(2)]))
    peer.end()
    const seen: Buffer[] = []
    for await (const f of transport) seen.push(f)
    expect(seen).toEqual([frame(1), frame(2)])
  })

  it('pauses reading above the high water mark and resumes when drained', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false, highWaterMark: 40 })
    const f = frame(1)
    peer.send(Buffer.concat([f, f, f, f]))
    await new Promise((r) => setImmediate(r))
    const stream = (transport as unknown as { stream: { isPaused(): boolean } }).stream
    expect(stream.isPaused()).toBe(true)
    for (let i = 0; i < 4; i++) await transport.readFrame()
    expect(stream.isPaused()).toBe(false)
  })

  it('an aborted read gives up its place and does not take the next frame', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    const controller = new AbortController()
    const abandoned = transport.readFrame({ signal: controller.signal })
    const reason = new Error('query timeout')
    controller.abort(reason)
    await expect(abandoned).rejects.toBe(reason)
    const next = transport.readFrame()
    peer.send(frame(5))
    expect(await next).toEqual(frame(5))
    await expect(transport.readFrame({ signal: AbortSignal.abort() })).rejects.toThrow()
  })

  it('close() discards frames nobody read and does not wait on a paused stream', async () => {
    const { transport, peer } = createMemoryTransport({
      trace: false,
      highWaterMark: 10,
      closeTimeout: 3000,
    })
    peer.send(Buffer.concat([frame(1), frame(2)]))
    await new Promise((r) => setImmediate(r))
    const started = Date.now()
    await transport.close()
    expect(Date.now() - started).toBeLessThan(500)
    await expect(transport.readFrame()).rejects.toThrow(Db2ConnectionError)
  })
})

describe('StreamTransport.writeStream', () => {
  it('writes the pieces of a DSS in order as they come', async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    const whole = frame(9)
    async function* pieces() {
      yield whole.subarray(0, 5)
      yield whole.subarray(5)
    }
    await transport.writeStream(pieces())
    expect(peer.sent).toEqual(whole)
  })

  it('stops with the source error', async () => {
    const { transport } = createMemoryTransport({ trace: false })
    async function* failing() {
      yield frame(1).subarray(0, 3)
      throw new Error('source broke')
    }
    await expect(transport.writeStream(failing())).rejects.toThrow('source broke')
  })
})
