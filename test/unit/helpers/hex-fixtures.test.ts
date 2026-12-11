import { describe, expect, it } from 'vitest'
import { bytesDiff } from '../../helpers/bytes-diff'
import { ddm, dss } from '../../helpers/ddm-build'
import {
  formatHexFixture,
  loadConversation,
  loadHexFixture,
  parseHexFixture,
} from '../../helpers/hex-fixtures'

const ebcdic = (s: string) =>
  Buffer.from([...s].map((c) => ({ d: 0x84, b: 0x82, '2': 0xf2, n: 0x95, o: 0x96, e: 0x85 })[c]!))

// Stand-in for the real EXCSAT builder until protocol/commands/excsat.ts exists.
const buildExcsat = (extnam: string) =>
  dss(
    ddm(
      0x1041,
      ddm(0x115e, ebcdic(extnam)),
      ddm(0x1404, Buffer.from('1403000724070007240f00071440000714740005', 'hex')),
    ),
  )

describe('hex fixtures', () => {
  it('parses comments, markers, spaced and packed hex', () => {
    const chunks = parseHexFixture('# hi\nd0 41 // x\n@send\nd041\n@recv\n00')
    expect(chunks).toEqual([
      { direction: undefined, bytes: Buffer.from('d041', 'hex') },
      { direction: 'send', bytes: Buffer.from('d041', 'hex') },
      { direction: 'recv', bytes: Buffer.from('00', 'hex') },
    ])
  })

  it('reports bad hex with a line number', () => {
    expect(() => parseHexFixture('00\nzz', 'x.hex')).toThrow('x.hex:2: bad hex "zz"')
    expect(() => parseHexFixture('@sideways', 'x.hex')).toThrow('x.hex:1: unknown marker')
  })

  it('loads a fixture file by direction', () => {
    expect(loadConversation('examples/excsat.hex')).toHaveLength(1)
    expect(loadHexFixture('examples/excsat.hex', 'recv')).toHaveLength(0)
    expect(loadHexFixture('examples/excsat.hex', 'send')).toHaveLength(45)
  })

  it('matches a built EXCSAT against the fixture', () => {
    expect(buildExcsat('db2node')).toEqualBytes(loadHexFixture('examples/excsat.hex'))
  })

  it('round-trips through formatHexFixture', () => {
    const chunks = [
      { direction: 'send' as const, bytes: buildExcsat('db2node') },
      { direction: 'recv' as const, bytes: dss(ddm(0x1443), { type: 2 }) },
    ]
    const text = formatHexFixture(chunks, 'recorded by test')
    expect(text).toContain('# RQSDSS corr=1 len=45 @0000')
    expect(parseHexFixture(text)).toEqual(chunks)
  })
})

describe('fixture secret scrubbing', () => {
  const secchk = dss(
    ddm(0x106e, ddm(0x11a0, Buffer.from('db2inst1')), ddm(0x11a1, Buffer.from('hunter2'))),
  )

  it('replaces the password with * of the same length', () => {
    const text = formatHexFixture([{ direction: 'send', bytes: secchk }])
    const [chunk] = parseHexFixture(text)
    expect(chunk!.bytes.length).toBe(secchk.length)
    expect(chunk!.bytes.toString('latin1')).toContain('db2inst1')
    expect(chunk!.bytes.toString('latin1')).toContain('*******')
    expect(text).not.toMatch(/68 75 6e/)
  })

  it('refuses to write a security frame it cannot parse', () => {
    expect(() => formatHexFixture([{ bytes: secchk.subarray(0, secchk.length - 2) }])).toThrow(
      /cannot scrub/,
    )
  })

  it('rejects direction filters on fixtures with undirected hex', () => {
    expect(() => loadHexFixture('examples/undirected.hex', 'send')).toThrow(/no direction/)
  })
})

describe('bytes diff', () => {
  it('is undefined for equal buffers', () => {
    expect(bytesDiff(Buffer.from('ab'), Buffer.from('ab'))).toBeUndefined()
  })

  it('points at the first difference and the changed object', () => {
    const diff = bytesDiff(buildExcsat('db2nodd'), loadHexFixture('examples/excsat.hex'))!
    expect(diff).toContain('bytes differ at offset 20 (0x14): actual 0x84, expected 0x85')
    expect(diff).toMatch(/^- +X'115E' len=11 @000a +84 82 f2 95 96 84 85/m)
    expect(diff).toMatch(/^\+ +X'115E' len=11 @000a +84 82 f2 95 96 84 84/m)
  })

  it('reports length differences', () => {
    expect(bytesDiff(Buffer.from('ab'), Buffer.from('abc'))).toContain(
      'actual <end>, expected 0x63; lengths actual 2, expected 3',
    )
  })

  it('fails toEqualBytes with the diff as the message', () => {
    expect(() => expect(Buffer.from('ab')).toEqualBytes(Buffer.from('ac'))).toThrow(
      /bytes differ at offset 1/,
    )
  })
})
