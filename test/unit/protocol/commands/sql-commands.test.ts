import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ReplyError, Db2SqlError } from '../../../../src/errors'
import {
  buildExcsqlimm,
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
    expect(ebcdic.decode(pkg, 0, 62)).toBe(
      'TESTDB            NULLID            SYSSH200          SYSLVL01',
    )
    expect(pkg.readUInt16BE(62)).toBe(3)
    expect([...params[1]!.data]).toEqual([0xf1])
    expect(readDdmObjects(data[0]!)[0]!.codePoint).toBe(CP.SQLSTT)
  })

  it('refuse names that do not fit PKGNAMCSN', () => {
    const w = new DdmWriter()
    expect(() => writePkgnamcsn(w, 'X'.repeat(19), section, ebcdic)).toThrow(RangeError)
    expect(() => writePkgnamcsn(w, 'TESTDB', { ...section, section: 0 }, ebcdic)).toThrow(
      RangeError,
    )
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
