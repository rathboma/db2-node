import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import {
  buildExcsqlstt,
  parsePkgnamcsn,
  parseRslsetrm,
  parseSqldtard,
} from '../../../../src/protocol/commands'
import { CP, readDdmObjects } from '../../../../src/protocol/ddm'
import { ddm } from '../../../helpers/ddm-build'

const ebcdic = getCodec(500)
const section = {
  collection: 'NULLID',
  packageId: 'SYSSH200',
  consistencyToken: 'SYSLVL01',
  section: 4,
}
const target = { rdbnam: 'TESTDB', section, ddmCodec: ebcdic }

const params = (command: Buffer) => readDdmObjects(readDdmObjects(command)[0]!.data)

describe('CALL result sets', () => {
  it('EXCSQLSTT asks for every result set with block options', () => {
    const cmd = buildExcsqlstt(target, {
      allowCommit: true,
      outputExpected: true,
      resultSets: { blockSize: 65536, extraBlocks: 0 },
    })
    const p = params(cmd)
    expect(p.map((o) => o.codePoint)).toEqual([
      CP.PKGNAMCSN,
      CP.RDBCMTOK,
      CP.OUTEXP,
      CP.QRYBLKSZ,
      CP.MAXRSLCNT,
    ])
    expect(Buffer.from(p.at(-1)!.data).toString('hex')).toBe('ffff')
  })

  it('parses the package sections in RSLSETRM, round-tripping PKGNAMCSN', () => {
    const pkg = (sn: number) => {
      const cmd = buildExcsqlstt(
        { ...target, section: { ...section, section: sn } },
        {
          allowCommit: true,
        },
      )
      return params(cmd)[0]!
    }
    const one = pkg(7)
    expect(parsePkgnamcsn(one, ebcdic)).toEqual({ ...section, section: 7 })
    const wire = (o: { data: Uint8Array }) => ddm(CP.PKGNAMCSN, o.data)
    const rm = readDdmObjects(
      ddm(
        CP.RSLSETRM,
        ddm(CP.SVRCOD, Buffer.from([0, 0])),
        ddm(CP.PKGSNLST, wire(pkg(7)), wire(pkg(8))),
      ),
    )[0]!
    expect(parseRslsetrm(rm, ebcdic).map((s) => s.section)).toEqual([7, 8])
    const empty = readDdmObjects(ddm(CP.RSLSETRM, ddm(CP.SVRCOD, Buffer.from([0, 0]))))[0]!
    expect(parseRslsetrm(empty, ebcdic)).toEqual([])
  })

  it('refuses PKGNAMCSN forms it cannot read', () => {
    const short = readDdmObjects(ddm(CP.PKGNAMCSN, Buffer.alloc(40)))[0]!
    expect(() => parsePkgnamcsn(short, ebcdic)).toThrow(/40 bytes/)
  })

  it('splits SQLDTARD into its descriptor and data', () => {
    const obj = readDdmObjects(
      ddm(CP.SQLDTARD, ddm(CP.FDODSC, Buffer.from([1, 2])), ddm(CP.FDODTA, Buffer.from([3]))),
    )[0]!
    const { descriptor, data } = parseSqldtard(obj)
    expect([...descriptor, ...data]).toEqual([1, 2, 3])
    const bad = readDdmObjects(ddm(CP.SQLDTARD, ddm(CP.FDODSC, Buffer.from([1]))))[0]!
    expect(() => parseSqldtard(bad)).toThrow(/FDODTA/)
  })
})
