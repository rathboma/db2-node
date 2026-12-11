import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ProtocolError } from '../../../../src/errors'
import {
  SecMec,
  buildAccrdb,
  buildAccsec,
  buildExcsat,
  buildSecchk,
  parseAccrdbrm,
  parseAccsecrd,
  parseExcsatrd,
  parseSecchkrm,
} from '../../../../src/protocol/commands'
import { CP, readDdmObject, readDdmObjects } from '../../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../../src/protocol/dss'
import { ddm, hex } from '../../../helpers/ddm-build'
import { loadHexFixture } from '../../../helpers/hex-fixtures'

const ebcdic = getCodec(500)
const one = (bytes: Buffer) => readDdmObject(bytes, 0)

/** Reply objects of a recorded session fixture, in order. */
function recorded(name: string) {
  return decodeDssFrames(loadHexFixture(`session/${name}.hex`, 'recv')).flatMap((d) =>
    readDdmObjects(d.payload),
  )
}

describe('EXCSAT', () => {
  it('builds the command with EBCDIC strings and manager levels', () => {
    const bytes = buildExcsat(
      {
        extnam: 'app',
        srvnam: 'h',
        srvclsnm: 'QDB2/NODEJS',
        srvrlslv: 'DNC00000',
        managers: new Map([[CP.AGENT, 10]]),
      },
      ebcdic,
    )
    const params = readDdmObjects(one(bytes).data)
    expect(one(bytes).codePoint).toBe(CP.EXCSAT)
    expect(params.map((p) => p.codePoint)).toEqual([
      CP.EXTNAM,
      CP.SRVNAM,
      CP.SRVRLSLV,
      CP.MGRLVLLS,
      CP.SRVCLSNM,
    ])
    expect(Buffer.from(params[0]!.data)).toEqual(hex('81 97 97'))
    expect(Buffer.from(params[3]!.data)).toEqual(hex('14 03 00 0a'))
  })

  it('parses a recorded EXCSATRD', () => {
    const attrs = parseExcsatrd(recorded('connect-usridpwd')[0]!)
    expect(attrs).toMatchObject({
      srvclsnm: 'QDB2/LINUXX8664',
      srvnam: 'db2inst1',
      srvrlslv: 'SQL11058',
    })
    expect(attrs.managers.get(CP.UNICODEMGR)).toBe(0)
    expect(attrs.managers.get(CP.SECMGR)).toBe(10)
  })

  it('rejects a bad manager level list and the wrong object', () => {
    expect(() => parseExcsatrd(one(ddm(CP.EXCSATRD, ddm(CP.MGRLVLLS, hex('14 03 00')))))).toThrow(
      Db2ProtocolError,
    )
    expect(() => parseExcsatrd(one(ddm(CP.ACCSECRD)))).toThrow(/EXCSATRD/)
  })
})

describe('ACCSEC', () => {
  it('builds the command, padding RDBNAM to 18 bytes', () => {
    const params = readDdmObjects(
      one(buildAccsec({ secmec: 9, rdbnam: 'TESTDB', sectkn: Buffer.alloc(32, 7) }, ebcdic)).data,
    )
    expect(params.map((p) => p.codePoint)).toEqual([CP.SECMEC, CP.RDBNAM, CP.SECTKN])
    expect(params[1]!.data).toHaveLength(18)
    expect(ebcdic.decode(params[1]!.data)).toBe('TESTDB            ')
  })

  it('parses an accepting reply and a refusal that lists the alternatives', () => {
    expect(parseAccsecrd(recorded('connect-usridpwd')[1]!)).toEqual({
      secmec: [3],
      sectkn: undefined,
      secchkcd: undefined,
    })
    const refusal = parseAccsecrd(recorded('encrypt-refuses-usridpwd')[1]!)
    expect(refusal.secmec).toEqual([7, 9, 10])
    expect(refusal.secchkcd).toBe(1)
    const encrypted = parseAccsecrd(recorded('encrypt-eusridpwd')[1]!)
    expect(encrypted.secmec).toEqual([9])
    expect(encrypted.sectkn).toHaveLength(32)
    expect(encrypted.encalg).toEqual([1])
    expect(refusal.encalg).toEqual([1, 2])
    const aes = parseAccsecrd(recorded('encrypt-aes')[1]!)
    expect(aes).toMatchObject({ secmec: [9], encalg: [2] })
    expect(aes.sectkn).toHaveLength(64)
  })

  it('needs a SECMEC', () => {
    expect(() => parseAccsecrd(one(ddm(CP.ACCSECRD, ddm(CP.SECMEC, hex('00')))))).toThrow(/SECMEC/)
  })
})

describe('SECCHK', () => {
  it('builds clear-text credentials', () => {
    const bytes = buildSecchk(
      'TESTDB',
      { secmec: SecMec.USRIDPWD, user: 'u', password: 'p' },
      ebcdic,
    )
    const params = readDdmObjects(one(bytes).data)
    expect(params.map((p) => p.codePoint)).toEqual([CP.SECMEC, CP.RDBNAM, CP.USRID, CP.PASSWORD])
    expect(Buffer.from(params[3]!.data)).toEqual(ebcdic.encode('p'))
  })

  it('builds encrypted credentials as two SECTKNs', () => {
    const creds = {
      secmec: SecMec.EUSRIDPWD,
      encryptedUser: Buffer.alloc(8, 1),
      encryptedPassword: Buffer.alloc(8, 2),
    }
    const params = readDdmObjects(one(buildSecchk('TESTDB', creds, ebcdic)).data)
    expect(params.map((p) => p.codePoint)).toEqual([CP.SECMEC, CP.RDBNAM, CP.SECTKN, CP.SECTKN])
  })

  it('parses SECCHKRM', () => {
    expect(parseSecchkrm(recorded('connect-usridpwd')[2]!)).toEqual({ svrcod: 0, secchkcd: 0 })
    expect(parseSecchkrm(recorded('bad-password')[2]!)).toEqual({ svrcod: 8, secchkcd: 0x0f })
    expect(() => parseSecchkrm(one(ddm(CP.SECCHKRM, ddm(CP.SVRCOD, hex('0000')))))).toThrow(
      /missing required/,
    )
  })
})

describe('ACCRDB', () => {
  it('builds the command with type definitions and CCSID overrides', () => {
    const bytes = buildAccrdb(
      {
        rdbnam: 'TESTDB',
        prdid: 'DNC00000',
        typdefnam: 'QTDSQLX86',
        typdefovr: { sbc: 1208, dbc: 1200 },
        crrtkn: hex('01'),
      },
      ebcdic,
    )
    const params = readDdmObjects(one(bytes).data)
    expect(params.map((p) => p.codePoint)).toEqual([
      CP.RDBNAM,
      CP.RDBACCCL,
      CP.PRDID,
      CP.TYPDEFNAM,
      CP.CRRTKN,
      CP.TYPDEFOVR,
    ])
    expect(Buffer.from(params[1]!.data)).toEqual(hex('2407'))
    expect(readDdmObjects(params[5]!.data).map((p) => p.codePoint)).toEqual([
      CP.CCSIDSBC,
      CP.CCSIDDBC,
    ])
  })

  it('parses a recorded ACCRDBRM', () => {
    const reply = parseAccrdbrm(recorded('connect-usridpwd')[3]!, ebcdic)
    expect(reply).toMatchObject({
      svrcod: 0,
      prdid: 'SQL11058',
      typdefnam: 'QTDSQLX86',
      typdefovr: { sbc: 1208, dbc: 1200, mbc: 1208 },
    })
    expect(reply.rdbinttkn).toBeDefined()
  })
})
