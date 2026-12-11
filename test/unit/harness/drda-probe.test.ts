import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { walkDss } from '../../../src/trace'
import { dss, ddm } from '../../helpers/ddm-build'
import {
  buildProbeRequest,
  chainStatus,
  ebcdic,
  probeDrda,
  uint16Params,
} from '../../integration/harness/drda-probe'

describe('buildProbeRequest', () => {
  it('sends one EXCSAT without a security mechanism', () => {
    const frames = walkDss(buildProbeRequest('TESTDB'))
    expect(frames).toHaveLength(1)
    expect(frames[0]!.chained).toBe(false)
    expect(frames[0]!.objects.map((o) => o.codePoint)).toEqual([0x1041])
  })

  it('chains EXCSAT and ACCSEC with the requested SECMEC and padded RDBNAM', () => {
    const frames = walkDss(buildProbeRequest('TESTDB', 9))
    expect(frames.map((f) => [f.chained, f.correlationId])).toEqual([
      [true, 1],
      [false, 2],
    ])
    const accsec = frames[1]!.objects[0]!
    expect(accsec.codePoint).toBe(0x106d)
    expect(uint16Params(accsec, 0x11a2)).toEqual([9])
    const rdbnam = accsec.children!.find((c) => c.codePoint === 0x2110)!
    expect(Buffer.from(rdbnam.data)).toEqual(ebcdic('TESTDB'.padEnd(18)))
  })
})

describe('chainStatus', () => {
  const one = dss(ddm(0x1443))
  const chained = dss(ddm(0x1443), { chained: true })

  it('is complete after an unchained DSS', () => {
    expect(chainStatus(one)).toBe('complete')
    expect(chainStatus(Buffer.concat([chained, one]))).toBe('complete')
  })

  it('is partial while bytes or chained DSSs are missing', () => {
    expect(chainStatus(Buffer.alloc(0))).toBe('partial')
    expect(chainStatus(one.subarray(0, 4))).toBe('partial')
    expect(chainStatus(one.subarray(0, one.length - 1))).toBe('partial')
    expect(chainStatus(chained)).toBe('partial')
  })

  it('is invalid for non-DRDA bytes or data after the chain', () => {
    expect(chainStatus(Buffer.from('HTTP/1.1 400 Bad'))).toBe('invalid')
    expect(chainStatus(Buffer.concat([one, one]))).toBe('invalid')
  })
})

describe('ebcdic', () => {
  it('maps probe characters to CCSID 500', () => {
    expect(ebcdic('db2node-Z9 _').toString('hex')).toBe('8482f29596848560e9f9406d')
  })

  it('refuses characters outside the small table', () => {
    expect(() => ebcdic('é')).toThrow(/no EBCDIC mapping/)
  })
})

describe('probeDrda', () => {
  let server: net.Server | undefined
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())))

  const listen = (onData: (socket: net.Socket, data: Buffer) => void) =>
    new Promise<number>((resolve) => {
      server = net.createServer((s) => s.on('data', (d) => onData(s, d)))
      server.listen(0, '127.0.0.1', () => resolve((server!.address() as net.AddressInfo).port))
    })
  const target = (port: number) => ({
    profile: 'default' as const,
    host: '127.0.0.1',
    port,
    database: 'TESTDB',
    user: 'u',
    password: 'p',
  })

  it('resolves with the reply objects, even when the reply arrives in pieces', async () => {
    const reply = Buffer.concat([dss(ddm(0x1443), { chained: true }), dss(ddm(0x14ac))])
    const port = await listen((s) => {
      s.write(reply.subarray(0, 5))
      setTimeout(() => s.write(reply.subarray(5)), 10)
    })
    const result = await probeDrda(target(port))
    expect(result.objects.map((o) => o.codePoint)).toEqual([0x1443, 0x14ac])
  })

  it('rejects a reply that is not DRDA', async () => {
    const port = await listen((s) => s.end('nope nope nope'))
    await expect(probeDrda(target(port))).rejects.toThrow(/not DRDA/)
  })

  it('rejects when the server closes without answering', async () => {
    const port = await listen((s) => s.end())
    await expect(probeDrda(target(port))).rejects.toThrow(/closed/)
  })
})
