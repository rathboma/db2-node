import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ProtocolError } from '../../../../src/errors'
import { CP, readDdmObjects } from '../../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../../src/protocol/dss'
import { parseSqlcard } from '../../../../src/protocol/sql'
import { loadHexFixture } from '../../../helpers/hex-fixtures'

const options = { littleEndian: true, codec: getCodec(1208) }

function recordedSqlcard() {
  const objects = decodeDssFrames(loadHexFixture('session/connect-usridpwd.hex', 'recv')).flatMap(
    (d) => readDdmObjects(d.payload),
  )
  return objects.find((o) => o.codePoint === CP.SQLCARD)!.data
}

describe('parseSqlcard', () => {
  it('parses the SQLCA Db2 sends after ACCRDB', () => {
    const ca = parseSqlcard(recordedSqlcard(), options)!
    expect(ca).toMatchObject({
      sqlcode: 0,
      sqlstate: '00000',
      sqlerrproc: 'SQL11058',
      rdbName: 'TESTDB',
    })
    expect(ca.sqlerrd).toEqual([1, 1, 0, 3, 0, 0])
    expect(ca.sqlwarn).toBe('           ')
    expect(ca.tokens).toContain('DB2INST1')
    expect(ca.tokens).toContain('QDB2/LINUXX8664')
  })

  it('returns undefined for a null SQLCA', () => {
    expect(parseSqlcard(Buffer.from([0xff]), options)).toBeUndefined()
  })

  it('reads big-endian numbers when told to', () => {
    const data = Buffer.concat([
      Buffer.from([0, 0xff, 0xff, 0xfe, 0x0c]),
      Buffer.from('42704SQLNQ1F0'),
      Buffer.from([0xff]),
    ])
    expect(parseSqlcard(data, { ...options, littleEndian: false })).toMatchObject({
      sqlcode: -500,
      sqlstate: '42704',
      sqlerrproc: 'SQLNQ1F0',
    })
  })

  it('throws a protocol error for a short SQLCA', () => {
    expect(() => parseSqlcard(recordedSqlcard().subarray(0, 40), options)).toThrow(Db2ProtocolError)
  })
})
