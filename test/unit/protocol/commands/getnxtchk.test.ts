import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { buildGetnxtchk, buildOpnqry, parseLobChunk } from '../../../../src/protocol/commands'
import { CP, readDdmObjects } from '../../../../src/protocol/ddm'
import { ddm, hex } from '../../../helpers/ddm-build'

const target = {
  rdbnam: 'TESTDB',
  section: {
    collection: 'NULLID',
    packageId: 'SYSSH200',
    consistencyToken: 'SYSLVL01',
    section: 1,
  },
  ddmCodec: getCodec(500),
}
const params = (command: Buffer) => readDdmObjects(readDdmObjects(command)[0]!.data)

describe('GETNXTCHK', () => {
  it('sends what IBM JDBC sends to Db2 11.5 (recorded), without its MONITOR', () => {
    const ref = hex('ffffffff22413e3a')
    const cmd = buildGetnxtchk(target, {
      instance: 0n,
      reference: ref,
      maxBytes: 1 << 20,
      first: true,
    })
    const [command] = readDdmObjects(cmd)
    expect(command!.codePoint).toBe(0x2015)
    // Recorded: PKGNAMCSN, then these, then MONITOR.
    expect(
      params(cmd)
        .slice(1)
        .map((p) => [p.codePoint.toString(16), Buffer.from(p.data).toString('hex')]),
    ).toEqual([
      ['215b', '0000000000000000'],
      ['214d', '03'],
      ['214f', 'ffffffff22413e3a'],
      ['214e', '0000000000100000'],
      ['2162', 'f1'],
    ])
    const next = buildGetnxtchk(target, {
      instance: 0n,
      reference: ref,
      maxBytes: 100,
      first: false,
    })
    expect(params(next).map((p) => p.codePoint)).not.toContain(CP.GETNXTFST)
    expect(() =>
      buildGetnxtchk(target, { instance: 0n, reference: hex('01'), maxBytes: 1, first: true }),
    ).toThrow(/8 bytes/)
  })

  it('reads a chunk: the null indicator only for a nullable column, and the last flag', () => {
    const end = (last: boolean) =>
      ddm(CP.ENDDTARM, ddm(CP.SVRCOD, hex('0000')), ...(last ? [ddm(CP.ENDDTA, hex('f1'))] : []))
    const replies = (data: Buffer, last: boolean) =>
      readDdmObjects(Buffer.concat([ddm(CP.EXTDTA, data), end(last)]))
    expect(parseLobChunk(replies(hex('00616263'), false), true)).toEqual({
      data: Buffer.from('abc'),
      last: false,
    })
    expect(parseLobChunk(replies(hex('00616263'), true), false)).toEqual({
      data: hex('00616263'),
      last: true,
    })
    expect(() => parseLobChunk(replies(hex('ff'), false), true)).toThrow(/null indicator/)
    expect(() => parseLobChunk(readDdmObjects(ddm(CP.EXTDTA, hex('00'))), true)).toThrow(/ENDDTARM/)
  })
})

describe('OPNQRY with the dynamic LOB format', () => {
  const blocks = { blockSize: 32767, extraBlocks: 0 }
  it('asks for DYNDTAFMT with the size limits', () => {
    const cmd = buildOpnqry(target, blocks, { smallBytes: 0x3000, mediumBytes: 0x100000 })
    const byCp = new Map(params(cmd).map((p) => [p.codePoint, Buffer.from(p.data).toString('hex')]))
    expect(byCp.get(CP.DYNDTAFMT)).toBe('f1')
    expect(byCp.get(CP.SMLDTASZ)).toBe('0000000000003000')
    expect(byCp.get(CP.MEDDTASZ)).toBe('0000000000100000')
    expect(params(buildOpnqry(target, blocks)).map((p) => p.codePoint)).not.toContain(CP.DYNDTAFMT)
  })

  it('refuses limits out of range', () => {
    expect(() => buildOpnqry(target, blocks, { smallBytes: 40000, mediumBytes: 50000 })).toThrow(
      RangeError,
    )
    expect(() => buildOpnqry(target, blocks, { smallBytes: 100, mediumBytes: 10 })).toThrow(
      RangeError,
    )
  })
})
