import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../../src/errors'
import {
  DssType,
  ReplyCollector,
  buildRequestChain,
  collectReplies,
  decodeDssFrames,
  encodeDss,
} from '../../../../src/protocol/dss'
import type { Dss } from '../../../../src/protocol/dss'
import { createMemoryTransport } from '../../../../src/transport'
import { ddm, hex } from '../../../helpers/ddm-build'

const obj = (cp: number) => ddm(cp, hex('00 05 11 49 00'))

function reply(type: DssType, correlationId: number, chained: boolean, cp = 0x2201): Buffer {
  return encodeDss({ type, correlationId, chained }, obj(cp))
}

describe('buildRequestChain', () => {
  it('numbers requests and sets chaining flags', () => {
    const chain = buildRequestChain([
      { type: DssType.REQUEST, payload: obj(0x200d) },
      { type: DssType.OBJECT, payload: obj(0x2414), sameCorrelator: true },
      { type: DssType.REQUEST, payload: obj(0x200c) },
      { type: DssType.REQUEST_NO_REPLY, payload: obj(0x200e) },
    ])
    expect(chain.correlationIds).toEqual([1, 1, 2, 3])
    expect(chain.expectedReplies).toEqual([1, 2])
    const frames = decodeDssFrames(chain.bytes)
    expect(frames.map((f) => [f.type, f.correlationId, f.chained, f.sameCorrelator])).toEqual([
      [1, 1, true, true],
      [3, 1, true, false],
      [1, 2, true, false],
      [5, 3, false, false],
    ])
  })

  it('starts at the given correlation id and sets continue-on-error', () => {
    const chain = buildRequestChain(
      [
        { type: DssType.REQUEST, payload: obj(0x200a), continueOnError: true },
        { type: DssType.REQUEST, payload: obj(0x200a) },
      ],
      10,
    )
    const frames = decodeDssFrames(chain.bytes)
    expect(frames.map((f) => [f.correlationId, f.continueOnError])).toEqual([
      [10, true],
      [11, false],
    ])
  })

  it('wraps correlation ids from 65535 to 1', () => {
    const chain = buildRequestChain(
      [
        { type: DssType.REQUEST, payload: obj(0x200a) },
        { type: DssType.REQUEST, payload: obj(0x200a) },
      ],
      0xffff,
    )
    expect(chain.correlationIds).toEqual([0xffff, 1])
  })

  it('refuses chains that cannot be encoded', () => {
    expect(() => buildRequestChain([])).toThrow(RangeError)
    expect(() =>
      buildRequestChain([{ type: DssType.OBJECT, payload: obj(1), sameCorrelator: true }]),
    ).toThrow(/first DSS/)
    expect(() =>
      buildRequestChain([{ type: DssType.REQUEST, payload: obj(1), continueOnError: true }]),
    ).toThrow(/continueOnError/)
    expect(() => buildRequestChain([{ type: 1, payload: obj(1) }], 0xffff + 1)).toThrow(RangeError)
  })
})

describe('ReplyCollector', () => {
  const decode = (buf: Buffer): Dss => decodeDssFrames(buf)[0]!

  it('routes a chain of 3 requests to their replies by correlation id', async () => {
    const chain = buildRequestChain([
      { type: DssType.REQUEST, payload: obj(0x200d) },
      { type: DssType.REQUEST, payload: obj(0x200c) },
      { type: DssType.REQUEST, payload: obj(0x200a) },
    ])
    const { transport, peer } = createMemoryTransport({ trace: false })
    peer.onWrite(() => {
      // Request 2 gets three DSSs, as OPNQRY does (OPNQRYRM, QRYDSC, QRYDTA).
      const replies = Buffer.concat([
        reply(DssType.REPLY, 1, true, 0x2411),
        reply(DssType.REPLY, 2, true, 0x2205),
        reply(DssType.OBJECT, 2, true, 0x241a),
        reply(DssType.OBJECT, 2, true, 0x241b),
        reply(DssType.REPLY, 3, false, 0x2408),
      ])
      // Deliver in awkward pieces to exercise the frame splitter too.
      for (let i = 0; i < replies.length; i += 7) peer.send(replies.subarray(i, i + 7))
    })
    await transport.write(chain.bytes)
    const replies = await collectReplies(() => transport.readFrame(), chain.expectedReplies)
    expect(replies.complete).toBe(true)
    expect(replies.missing).toEqual([])
    const codePoints = (id: number) =>
      replies.repliesFor(id).map((d) => Buffer.from(d.payload).readUInt16BE(2))
    expect(codePoints(1)).toEqual([0x2411])
    expect(codePoints(2)).toEqual([0x2205, 0x241a, 0x241b])
    expect(codePoints(3)).toEqual([0x2408])
    expect(replies.all).toHaveLength(5)
  })

  it('reports requests the server did not answer after an error', () => {
    const collector = new ReplyCollector([1, 2, 3])
    expect(collector.add(decode(reply(DssType.REPLY, 1, false)))).toBe(true)
    expect(collector.missing).toEqual([2, 3])
  })

  it('keeps replies with correlation id 0 apart, as the server uses it for errors it cannot place', () => {
    const c = new ReplyCollector([1, 2])
    c.add(decode(reply(DssType.REPLY, 1, true)))
    expect(c.add(decode(reply(DssType.REPLY, 0, false, 0x1210)))).toBe(true)
    expect(c.unattributed).toHaveLength(1)
    expect(c.all).toHaveLength(2)
    expect(c.missing).toEqual([2])
  })

  it('rejects replies that do not belong to the chain', () => {
    const c = new ReplyCollector([1, 2])
    expect(() => c.add(decode(reply(DssType.REPLY, 9, false)))).toThrow(/correlation id 9/)
    expect(() => c.add(decode(reply(DssType.REQUEST, 1, false)))).toThrow(/request DSS/)
    c.add(decode(reply(DssType.REPLY, 2, true)))
    expect(() => c.add(decode(reply(DssType.REPLY, 1, true)))).toThrow(/out of order/)
    c.add(decode(reply(DssType.REPLY, 2, false)))
    expect(() => c.add(decode(reply(DssType.REPLY, 2, false)))).toThrow(Db2ProtocolError)
  })

  it('rejects a reply that breaks the same-correlator promise', () => {
    const c = new ReplyCollector([1, 2])
    c.add(
      decode(encodeDss({ type: 2, correlationId: 1, chained: true, sameCorrelator: true }, obj(1))),
    )
    expect(() => c.add(decode(reply(DssType.REPLY, 2, false)))).toThrow(/shares correlation id 1/)
  })

  it('needs at least one expected reply', () => {
    expect(() => new ReplyCollector([])).toThrow(RangeError)
  })
})
