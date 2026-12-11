import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import {
  buildClsqry,
  buildCntqry,
  buildDscsqlstt,
  buildExcsqlstt,
  buildOpnqry,
  buildPrpsqlstt,
  parseOpnqryrm,
} from '../../../../src/protocol/commands'
import { CP, readDdmObjects } from '../../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../../src/protocol/dss'
import { loadConversation } from '../../../helpers/hex-fixtures'
import { ddm } from '../../../helpers/ddm-build'

const utf8 = getCodec(1208)
const clpSection = {
  collection: 'NULLID',
  packageId: 'SQLC2P31',
  consistencyToken: 'AAAAAGFk',
  section: 0xc9,
}
const target = { rdbnam: 'TESTDB', section: clpSection, ddmCodec: utf8 }
const blocks = { blockSize: 32767, extraBlocks: 0 }

const params = (command: Buffer) => {
  const [cmd] = readDdmObjects(command)
  return readDdmObjects(cmd!.data)
}
const codePoints = (command: Buffer) => params(command).map((p) => p.codePoint)

/** The commands IBM's CLP sent in recorded/simple-query.hex, by code point. */
function recordedCommands() {
  const out = new Map<number, Buffer>()
  for (const chunk of loadConversation('recorded/simple-query.hex')) {
    if (chunk.direction !== 'send') continue
    for (const d of decodeDssFrames(chunk.bytes)) {
      if (d.type !== 1) continue
      const [cmd] = readDdmObjects(d.payload)
      out.set(cmd!.codePoint, Buffer.from(d.payload))
    }
  }
  return out
}

describe('query commands', () => {
  it('build CLSQRY exactly as IBM CLP does', () => {
    const clp = recordedCommands().get(CP.CLSQRY)!
    expect(buildClsqry(target, 0n).toString('hex')).toBe(clp.toString('hex'))
  })

  it('build PRPSQLSTT asking for an extended SQLDA, with SQLSTT data', () => {
    const { command, data } = buildPrpsqlstt(target, { sql: 'VALUES 1', codec: utf8 })
    expect(codePoints(command)).toEqual([CP.PKGNAMCSN, CP.RTNSQLDA, CP.TYPSQLDA])
    expect([...params(command)[2]!.data]).toEqual([4])
    expect(readDdmObjects(data[0]!)[0]!.codePoint).toBe(CP.SQLSTT)
    expect([...params(buildDscsqlstt(target))[1]!.data]).toEqual([5])
  })

  it('build OPNQRY and CNTQRY with block options', () => {
    expect(codePoints(buildOpnqry(target, blocks))).toEqual([
      CP.PKGNAMCSN,
      CP.QRYBLKSZ,
      CP.QRYCLSIMP,
    ])
    const prefetch = buildOpnqry(target, { blockSize: 65536, extraBlocks: -1 })
    expect(codePoints(prefetch)).toContain(CP.MAXBLKEXT)
    expect(params(prefetch).find((p) => p.codePoint === CP.MAXBLKEXT)!.data).toEqual(
      Buffer.from([0xff, 0xff]),
    )
    const fetch = buildCntqry(target, 7n, blocks)
    expect(codePoints(fetch)).toEqual([CP.PKGNAMCSN, CP.QRYBLKSZ, CP.QRYINSID, CP.RTNEXTDTA])
    expect(Buffer.from(params(fetch)[2]!.data).readBigUInt64BE()).toBe(7n)
  })

  it('check block options', () => {
    expect(() => buildOpnqry(target, { blockSize: 100, extraBlocks: 0 })).toThrow(RangeError)
    expect(() => buildOpnqry(target, { blockSize: 512, extraBlocks: -2 })).toThrow(RangeError)
  })

  it('build EXCSQLSTT with RDBCMTOK and OUTEXP', () => {
    expect(codePoints(buildExcsqlstt(target, { allowCommit: true }))).toEqual([
      CP.PKGNAMCSN,
      CP.RDBCMTOK,
    ])
    const call = buildExcsqlstt(target, { allowCommit: false, outputExpected: true })
    expect(params(call).map((p) => [p.codePoint, p.data[0]])).toEqual([
      [CP.PKGNAMCSN, 0x54],
      [CP.RDBCMTOK, 0xf0],
      [CP.OUTEXP, 0xf1],
    ])
  })

  it('parse OPNQRYRM', () => {
    const rm = readDdmObjects(
      ddm(
        CP.OPNQRYRM,
        ddm(CP.SVRCOD, Buffer.from([0, 0])),
        ddm(CP.QRYPRCTYP, Buffer.from([0x24, 0x17])),
        ddm(CP.QRYINSID, Buffer.from([0, 0, 0, 0, 0, 0, 1, 2])),
        ddm(CP.SQLCSRHLD, Buffer.from([0xf1])),
      ),
    )[0]!
    expect(parseOpnqryrm(rm)).toEqual({ instance: 258n, protocol: CP.LMTBLKPRC, held: true })
  })
})
