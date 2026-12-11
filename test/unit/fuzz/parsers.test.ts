import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../src/errors'
import { DdmWriter, readDdmObjects, readParameters } from '../../../src/protocol/ddm'
import type { DdmObject } from '../../../src/protocol/ddm'
import { ReplyCollector, decodeDss, decodeDssFrames, encodeDss } from '../../../src/protocol/dss'
import { DssFrameSplitter } from '../../../src/transport'
import { getCodec } from '../../../src/encoding'
import {
  parseAccrdbrm,
  parseAccsecrd,
  parseExcsatrd,
  parseReplyMessage,
  parseSecchkrm,
} from '../../../src/protocol/commands'
import { parseSqlcard } from '../../../src/protocol/sql'
import { loadHexFixture } from '../../helpers/hex-fixtures'
import { FUZZ_SEED, seededRandom } from '../../helpers/random'
import type { Random } from '../../helpers/random'

// #24: feed truncated, mutated and random bytes to every parser. They must
// finish and either succeed or throw Db2ProtocolError, never anything else.

const ITERATIONS = 2000

function onlyProtocolErrors(fn: () => unknown, input: Uint8Array) {
  try {
    fn()
  } catch (err) {
    if (!(err instanceof Db2ProtocolError)) {
      throw new Error(`non-protocol error for input ${Buffer.from(input).toString('hex')}`, {
        cause: err,
      })
    }
  }
}

function readTree(buf: Uint8Array, depth = 0): void {
  for (const obj of readDdmObjects(buf)) walk(obj, depth)
}

function walk(obj: DdmObject, depth: number): void {
  if (depth > 3 || obj.data.length < 4) return
  try {
    for (const child of readParameters(obj)) walk(child, depth + 1)
  } catch (err) {
    // Data that is not parameters is fine at any depth; only the error type matters.
    if (!(err instanceof Db2ProtocolError)) throw err
  }
}

function mutate(rand: Random, input: Buffer): Buffer {
  const out = Buffer.from(input)
  switch (rand.int(4)) {
    case 0:
      return out.subarray(0, rand.int(out.length + 1))
    case 1:
      for (let i = 0, n = 1 + rand.int(4); i < n; i++) out[rand.int(out.length)] = rand.int(256)
      return out
    case 2: {
      const at = rand.int(out.length)
      return Buffer.concat([out.subarray(0, at), rand.bytes(1 + rand.int(8)), out.subarray(at)])
    }
    default:
      return rand.bytes(rand.int(64))
  }
}

function seeds(rand: Random): Buffer[] {
  const excsat = loadHexFixture('examples/excsat.hex', 'send')
  const continued = encodeDss({ type: 3, correlationId: 1 }, rand.bytes(70_000))
  const nested = new DdmWriter().begin(0x241b).param(0x146c, rand.bytes(40_000)).end().finish()
  return [excsat, continued, encodeDss({ type: 2, correlationId: 2 }, nested)]
}

describe(`fuzz (FUZZ_SEED=${FUZZ_SEED})`, () => {
  it('frame splitter', () => {
    const rand = seededRandom(FUZZ_SEED)
    const inputs = seeds(rand)
    for (let i = 0; i < ITERATIONS; i++) {
      const input = mutate(rand, inputs[rand.int(inputs.length)]!)
      onlyProtocolErrors(() => {
        const splitter = new DssFrameSplitter({ maxFrameBytes: 1 << 20 })
        for (let pos = 0; pos < input.length;) {
          const n = 1 + rand.int(4096)
          splitter.push(input.subarray(pos, pos + n))
          pos += n
        }
        splitter.finish()
      }, input)
    }
  })

  it('DSS decoder and reply collector', () => {
    const rand = seededRandom(FUZZ_SEED + 1)
    const inputs = seeds(rand)
    for (let i = 0; i < ITERATIONS; i++) {
      const input = mutate(rand, inputs[rand.int(inputs.length)]!)
      onlyProtocolErrors(() => {
        const collector = new ReplyCollector([1, 2])
        for (const dss of decodeDssFrames(input)) {
          readTree(dss.payload)
          if (!collector.complete) collector.add(dss)
        }
      }, input)
    }
  })

  it('DDM reader', () => {
    const rand = seededRandom(FUZZ_SEED + 2)
    const inputs = seeds(rand).map((f) => Buffer.from(decodeDss(f).payload))
    for (let i = 0; i < ITERATIONS; i++) {
      const input = mutate(rand, inputs[rand.int(inputs.length)]!)
      onlyProtocolErrors(() => readTree(input), input)
    }
  })
})

describe(`fuzz connect replies (FUZZ_SEED=${FUZZ_SEED})`, () => {
  const replies = decodeDssFrames(loadHexFixture('session/connect-usridpwd.hex', 'recv')).flatMap(
    (d) =>
      readDdmObjects(d.payload).map((o) =>
        Buffer.from(d.payload.subarray(o.offset, o.offset + o.length)),
      ),
  )
  const ebcdic = getCodec(500)
  const parsers: Array<(obj: DdmObject) => unknown> = [
    parseExcsatrd,
    parseAccsecrd,
    parseSecchkrm,
    (o) => parseAccrdbrm(o, ebcdic),
    (o) => parseReplyMessage(o, ebcdic),
    (o) => parseSqlcard(o.data, { littleEndian: true, codec: getCodec(1208) }),
  ]

  it('reply parsers and the SQLCARD parser', () => {
    const rand = seededRandom(FUZZ_SEED + 3)
    for (let i = 0; i < ITERATIONS; i++) {
      const input = mutate(rand, replies[rand.int(replies.length)]!)
      const parse = parsers[rand.int(parsers.length)]!
      onlyProtocolErrors(() => {
        for (const obj of readDdmObjects(input)) parse(obj)
      }, input)
    }
  })
})

describe(`round trip (FUZZ_SEED=${FUZZ_SEED})`, () => {
  interface Node {
    cp: number
    data?: Buffer
    children?: Node[]
  }

  function randomTree(rand: Random, depth: number): Node {
    const cp = 1 + rand.int(0xfffe)
    if (depth > 2 || rand.next() < 0.5) {
      const big = rand.next() < 0.05
      return { cp, data: rand.bytes(big ? 32_000 + rand.int(20_000) : rand.int(40)) }
    }
    return {
      cp,
      children: Array.from({ length: 1 + rand.int(3) }, () => randomTree(rand, depth + 1)),
    }
  }

  function write(w: DdmWriter, node: Node) {
    if (node.data) w.param(node.cp, node.data)
    else {
      w.begin(node.cp)
      node.children!.forEach((c) => write(w, c))
      w.end()
    }
  }

  function read(obj: DdmObject, like: Node): Node {
    if (like.data) return { cp: obj.codePoint, data: Buffer.from(obj.data) }
    const kids = readParameters(obj)
    return { cp: obj.codePoint, children: kids.map((k, i) => read(k, like.children![i]!)) }
  }

  it('random DDM trees survive writer, DSS segmentation and split delivery', () => {
    const rand = seededRandom(FUZZ_SEED + 3)
    for (let i = 0; i < 200; i++) {
      const tree = randomTree(rand, 0)
      const w = new DdmWriter()
      write(w, tree)
      const wire = encodeDss({ type: 3, correlationId: 1 + rand.int(0xfffe) }, w.finish())
      const splitter = new DssFrameSplitter()
      const frames: Buffer[] = []
      for (let pos = 0; pos < wire.length;) {
        const n = 1 + rand.int(50_000)
        frames.push(...splitter.push(wire.subarray(pos, pos + n)))
        pos += n
      }
      expect(frames).toHaveLength(1)
      const [obj] = readDdmObjects(decodeDss(frames[0]!).payload)
      expect(read(obj!, tree)).toEqual(tree)
    }
  })
})
