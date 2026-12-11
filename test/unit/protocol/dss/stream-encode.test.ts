import { describe, expect, it } from 'vitest'
import {
  DssType,
  buildRequestChain,
  decodeDssFrames,
  encodeDss,
  encodeStreamedDss,
  primeStreamedDss,
} from '../../../../src/protocol/dss'
import { seededRandom } from '../../../helpers/random'

const randomBytes = (n: number) => Buffer.from(seededRandom(n + 1).bytes(n))

async function* pieces(data: Buffer, size: number): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < data.length; at += size) yield data.subarray(at, at + size)
}

async function collect(gen: AsyncIterable<Buffer>): Promise<Buffer[]> {
  const out: Buffer[] = []
  for await (const b of gen) out.push(b)
  return out
}

const fields = { type: DssType.OBJECT, correlationId: 7, chained: true, sameCorrelator: true }
const prefix = Buffer.of(0x80, 0x04, 0x14, 0x6c, 0x00)

describe('encodeStreamedDss', () => {
  // Around the first segment (32761 payload bytes) and continuation (32765) edges.
  const sizes = [0, 1, 32756, 32757, 32760, 65000, 32756 + 32765, 32757 + 32765, 200_001]
  for (const size of sizes) {
    it(`writes ${size} streamed bytes exactly as encodeDss would`, async () => {
      const data = randomBytes(size)
      for (const piece of [1000, 32765, 70_000]) {
        const segments = await collect(
          encodeStreamedDss({ fields, prefix, source: pieces(data, piece) }),
        )
        expect(Buffer.concat(segments)).toEqual(encodeDss(fields, Buffer.concat([prefix, data])))
        // One whole segment per piece written, never more than 32767 bytes.
        for (const s of segments) expect(s.length).toBeLessThanOrEqual(0x7fff)
      }
    })
  }
})

describe('buildRequestChain with a streamed entry', () => {
  it('keeps order and flags, joining whole DSSs around the stream', async () => {
    const source = pieces(Buffer.alloc(40_000, 9), 4096)
    const chain = buildRequestChain([
      { type: DssType.REQUEST, payload: Buffer.from('cmd') },
      { type: DssType.OBJECT, payload: Buffer.from('dta'), sameCorrelator: true },
      { type: DssType.OBJECT, payload: prefix, stream: source, sameCorrelator: true },
      { type: DssType.REQUEST, payload: Buffer.from('commit') },
    ])
    expect(chain.bytes).toHaveLength(0)
    expect(chain.parts).toHaveLength(3)
    const [head, streamed, tail] = chain.parts
    expect(Buffer.isBuffer(head) && Buffer.isBuffer(tail)).toBe(true)
    if (!streamed || Buffer.isBuffer(streamed)) throw new Error('expected a streamed part')
    const bytes = Buffer.concat([
      head as Buffer,
      ...(await collect(encodeStreamedDss(streamed))),
      tail as Buffer,
    ])
    const frames = decodeDssFrames(bytes)
    expect(frames.map((f) => [f.correlationId, f.chained, f.sameCorrelator])).toEqual([
      [1, true, true],
      [1, true, true],
      [1, true, false],
      [2, false, false],
    ])
    expect(frames[2]!.payload.length).toBe(prefix.length + 40_000)
    expect(chain.expectedReplies).toEqual([1, 2])
  })
})

describe('primeStreamedDss', () => {
  const fields = { type: DssType.OBJECT, correlationId: 1, chained: false, sameCorrelator: false }

  it('reads the first chunk now and sends it with the rest', async () => {
    let reads = 0
    async function* source() {
      for (const c of [Buffer.from('ab'), Buffer.from('cd')]) {
        reads++
        yield c
      }
    }
    const { dss } = await primeStreamedDss({ fields, prefix: Buffer.alloc(0), source: source() })
    expect(reads).toBe(1)
    const parts: Buffer[] = []
    for await (const p of dss.source) parts.push(Buffer.from(p))
    expect(Buffer.concat(parts).toString()).toBe('abcd')
  })

  it('fails at once for a source that fails on its first read', async () => {
    // eslint-disable-next-line require-yield
    async function* source(): AsyncGenerator<Uint8Array> {
      throw new Error('ENOENT')
    }
    await expect(
      primeStreamedDss({ fields, prefix: Buffer.alloc(0), source: source() }),
    ).rejects.toThrow('ENOENT')
  })

  it('release() lets a source that was never sent clean up', async () => {
    let cleaned = false
    async function* source() {
      try {
        yield Buffer.from('x')
        yield Buffer.from('y')
      } finally {
        cleaned = true
      }
    }
    const { release } = await primeStreamedDss({
      fields,
      prefix: Buffer.alloc(0),
      source: source(),
    })
    await release()
    expect(cleaned).toBe(true)
  })
})
