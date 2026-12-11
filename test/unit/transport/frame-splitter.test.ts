import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../src/errors'
import { encodeDss } from '../../../src/protocol/dss'
import { DssFrameSplitter, scanFrame } from '../../../src/transport'
import { dss, hex } from '../../helpers/ddm-build'
import { loadHexFixture } from '../../helpers/hex-fixtures'

const big = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => i % 251))

describe('DssFrameSplitter', () => {
  it('returns a whole frame pushed in one chunk', () => {
    const frame = loadHexFixture('examples/excsat.hex', 'send')
    const splitter = new DssFrameSplitter()
    expect(splitter.push(frame)).toEqual([frame])
    expect(splitter.bufferedBytes).toBe(0)
  })

  it('reassembles a frame pushed one byte at a time', () => {
    const frame = loadHexFixture('examples/excsat.hex', 'send')
    const splitter = new DssFrameSplitter()
    const out: Buffer[] = []
    for (const b of frame) out.push(...splitter.push(Buffer.from([b])))
    expect(out).toHaveLength(1)
    expect(out[0]).toEqualBytes(frame)
  })

  it('splits several frames in one chunk and keeps a partial tail', () => {
    const a = dss(hex('00 04 10 41'), { correlationId: 1 })
    const b = dss(hex('00 05 11 49 08'), { correlationId: 2 })
    const splitter = new DssFrameSplitter()
    const both = Buffer.concat([a, b, b.subarray(0, 3)])
    expect(splitter.push(both)).toEqual([a, b])
    expect(splitter.bufferedBytes).toBe(3)
    expect(splitter.push(b.subarray(3))).toEqual([b])
  })

  it('reassembles a continued DSS split at every continuation header', () => {
    const frame = encodeDss({ type: 3, correlationId: 1 }, big(100_000))
    for (const cut of [5, 32767, 32768, 32769, 65532, 65533, 65534, frame.length - 1]) {
      const splitter = new DssFrameSplitter()
      expect(splitter.push(frame.subarray(0, cut))).toEqual([])
      expect(splitter.push(frame.subarray(cut))).toEqual([frame])
    }
  })

  it('handles a 4 MB frame in 1 KB chunks', () => {
    const frame = encodeDss({ type: 3, correlationId: 1 }, big(4 * 1024 * 1024))
    const splitter = new DssFrameSplitter()
    const out: Buffer[] = []
    for (let i = 0; i < frame.length; i += 1024)
      out.push(...splitter.push(frame.subarray(i, i + 1024)))
    expect(out).toHaveLength(1)
    expect(out[0]!.equals(frame)).toBe(true)
  })

  it('returns copies that later pushes do not overwrite', () => {
    const a = dss(hex('00 04 10 41'))
    const splitter = new DssFrameSplitter()
    const [first] = splitter.push(a)
    const b = encodeDss({ type: 3, correlationId: 2 }, Buffer.alloc(200_000, 0xff))
    splitter.push(b.subarray(0, 100))
    splitter.push(b.subarray(100))
    expect(first).toEqual(a)
  })

  it('releases a large buffer once only a small partial frame is left', () => {
    const splitter = new DssFrameSplitter()
    const large = encodeDss({ type: 3, correlationId: 1 }, big(5_000_000))
    splitter.push(Buffer.concat([large, hex('00 0a d0')]))
    const held = (splitter as unknown as { buf: Buffer }).buf.length
    expect(held).toBeLessThan(1024 * 1024)
    expect(splitter.push(hex('01 00 02 00 04 10 41'))).toHaveLength(1)
  })

  it('rejects a bad magic byte', () => {
    expect(() => new DssFrameSplitter().push(hex('00 06 d1 01 00 01'))).toThrow(Db2ProtocolError)
  })

  it('rejects a length shorter than the header', () => {
    expect(() => new DssFrameSplitter().push(hex('00 05 d0 01 00 01'))).toThrow(/shorter/)
  })

  it('rejects a continuation length of 2 or less', () => {
    const bad = Buffer.concat([hex('ff ff d0 03 00 01'), Buffer.alloc(32761), hex('00 02')])
    expect(() => new DssFrameSplitter().push(bad)).toThrow(/continuation length 2/)
  })

  it('rejects frames over maxFrameBytes before buffering them', () => {
    const splitter = new DssFrameSplitter({ maxFrameBytes: 40_000 })
    const frame = encodeDss({ type: 3, correlationId: 1 }, big(100_000))
    expect(() => splitter.push(frame.subarray(0, 32767 + 2))).toThrow(/maxFrameBytes/)
  })

  it('finish() reports a frame cut off at end of stream', () => {
    const splitter = new DssFrameSplitter()
    splitter.push(hex('00 0a d0'))
    expect(() => splitter.finish()).toThrow(/incomplete frame/)
    expect(() => new DssFrameSplitter().finish()).not.toThrow()
  })
})

describe('scanFrame', () => {
  it('resumes from its state', () => {
    const frame = encodeDss({ type: 3, correlationId: 1 }, big(70_000))
    const state = { next: 0, more: false }
    expect(scanFrame(frame, 0, 40_000, state)).toBeUndefined()
    expect(state.next).toBeGreaterThan(32767)
    expect(scanFrame(frame, 0, frame.length, state)).toBe(frame.length)
  })
})
