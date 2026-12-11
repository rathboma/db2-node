import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ReplyError, Db2SqlError } from '../../../../src/errors'
import {
  buildExcsqlimm,
  buildExcsqlset,
  expectSqlcard,
  parseEnduowrm,
  updatedDatabase,
  writePkgnamcsn,
} from '../../../../src/protocol/commands'
import { CP, DdmWriter, readDdmObjects } from '../../../../src/protocol/ddm'
import { ddm } from '../../../helpers/ddm-build'
import { nullSqlcard, sqlcard } from '../../../helpers/sql-replies'

const ebcdic = getCodec(500)
const utf8 = getCodec(1208)
const options = {
  context: 'executing SQL',
  codec: ebcdic,
  sqlcard: { littleEndian: true, codec: utf8 },
}
const section = {
  collection: 'NULLID',
  packageId: 'SYSSH200',
  consistencyToken: 'SYSLVL01',
  section: 3,
}
const objects = (...bufs: Buffer[]) => readDdmObjects(Buffer.concat(bufs))
const svrcod = (n: number) => ddm(CP.SVRCOD, Buffer.from([0, n]))

describe('SQL commands', () => {
  it('build EXCSQLIMM with PKGNAMCSN and RDBCMTOK, and SQLSTT data', () => {
    const { command, data } = buildExcsqlimm(
      { rdbnam: 'TESTDB', section, sql: 'VALUES 1' },
      ebcdic,
      utf8,
    )
    const [cmd] = readDdmObjects(command)
    expect(cmd!.codePoint).toBe(CP.EXCSQLIMM)
    const params = readDdmObjects(cmd!.data)
    expect(params.map((p) => p.codePoint)).toEqual([CP.PKGNAMCSN, CP.RDBCMTOK])
    const pkg = Buffer.from(params[0]!.data)
    expect(ebcdic.decode(pkg, 0, 54)).toBe('TESTDB            NULLID            SYSSH200          ')
    // PKGCNSTKN is a byte string: ASCII, not converted to the DDM CCSID.
    expect(pkg.subarray(54, 62).toString('hex')).toBe('5359534c564c3031')
    expect(pkg.readUInt16BE(62)).toBe(3)
    expect([...params[1]!.data]).toEqual([0xf1])
    expect(readDdmObjects(data[0]!)[0]!.codePoint).toBe(CP.SQLSTT)
  })

  it('build EXCSQLSET with PKGNAMCSN and one SQLSTT per statement', () => {
    const { command, data } = buildExcsqlset(
      { rdbnam: 'TESTDB', section, statements: ['SET SCHEMA A', "SET CLIENT USERID 'u'"] },
      ebcdic,
      utf8,
    )
    const [cmd] = readDdmObjects(command)
    expect(cmd!.codePoint).toBe(CP.EXCSQLSET)
    expect(readDdmObjects(cmd!.data).map((p) => p.codePoint)).toEqual([CP.PKGNAMCSN])
    expect(data).toHaveLength(2)
    const text = Buffer.from(readDdmObjects(data[1]!)[0]!.data)
    expect(text.subarray(5, -1).toString()).toBe("SET CLIENT USERID 'u'")
    expect(() => buildExcsqlset({ rdbnam: 'X', section, statements: [] }, ebcdic, utf8)).toThrow(
      RangeError,
    )
  })

  it('put statement text in the single-byte part of SQLSTT when asked', () => {
    const { data } = buildExcsqlimm(
      { rdbnam: 'TESTDB', section, sql: 'X', singleByteText: true },
      ebcdic,
      utf8,
    )
    expect(Buffer.from(readDdmObjects(data[0]!)[0]!.data).toString('hex')).toBe('ff000000000158')
  })

  it('match the EXCSQLIMM an IBM client sends, apart from the package', () => {
    // From recorded/execute-immediate.hex, with CLP's package and the UTF-8 DDM CCSID it switched to.
    const clp = {
      collection: 'NULLID',
      packageId: 'SQLC2P31',
      consistencyToken: 'AAAAAGFk',
      section: 0xcb,
    }
    const { command, data } = buildExcsqlimm(
      { rdbnam: 'TESTDB', section: clp, sql: 'DROP TABLE DB2NODE.RECORDER_TMP' },
      utf8,
      utf8,
    )
    expect(command.toString('hex')).toBe(
      '004d200a00442113' +
        Buffer.from('TESTDB            NULLID            SQLC2P31          AAAAAGFk').toString(
          'hex',
        ) +
        '00cb000521 05f1'.replace(/ /g, ''),
    )
    expect(data[0]!.toString('hex')).toBe(
      '00292414000000001f' + Buffer.from('DROP TABLE DB2NODE.RECORDER_TMP').toString('hex') + 'ff',
    )
  })

  it('refuse names that do not fit PKGNAMCSN', () => {
    const w = new DdmWriter()
    expect(() => writePkgnamcsn(w, 'X'.repeat(256), section, ebcdic)).toThrow(RangeError)
    expect(() => writePkgnamcsn(w, 'TESTDB', { ...section, section: 0 }, ebcdic)).toThrow(
      RangeError,
    )
    expect(() =>
      writePkgnamcsn(w, 'TESTDB', { ...section, consistencyToken: 'SHORT' }, ebcdic),
    ).toThrow(/consistency token/)
  })

  it('return the SQLCA, or undefined when it is null', () => {
    expect(expectSqlcard(objects(sqlcard(0, '00000', 4)), options)?.sqlerrd[2]).toBe(4)
    expect(expectSqlcard(objects(nullSqlcard()), options)).toBeUndefined()
  })

  it('turn a negative SQLCODE into Db2SqlError', () => {
    expect(() => expectSqlcard(objects(sqlcard(-803, '23505', 0, ['1', 'T'])), options)).toThrow(
      Db2SqlError,
    )
  })

  it('turn SQLERRRM with its SQLCA into Db2SqlError with the reply named', () => {
    const replies = objects(ddm(CP.SQLERRRM, svrcod(8)), sqlcard(-911, '40001', 0, ['2']))
    const err = (() => {
      try {
        expectSqlcard(replies, options)
      } catch (e) {
        return e
      }
    })()
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({ code: 'ROLLED_BACK', reply: 'SQLERRRM', severity: 8 })
  })

  it('keep DDM failures as Db2ReplyError', () => {
    const replies = objects(ddm(CP.PRCCNVRM, svrcod(8), ddm(CP.PRCCNVCD, Buffer.from([0x10]))))
    expect(() => expectSqlcard(replies, options)).toThrow(Db2ReplyError)
  })

  it('notice RDBUPDRM and read ENDUOWRM', () => {
    const upd = objects(ddm(CP.RDBUPDRM, svrcod(0)), nullSqlcard())
    expect(updatedDatabase(upd)).toBe(true)
    const end = objects(ddm(CP.ENDUOWRM, svrcod(4), ddm(CP.UOWDSP, Buffer.from([1]))))
    expect(parseEnduowrm(end, options)).toBe(1)
    expect(() => parseEnduowrm(objects(ddm(CP.ENDUOWRM, svrcod(4))), options)).toThrow(/UOWDSP/)
  })
})
