import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ProtocolError } from '../../../../src/errors'
import { CP, readDdmObjects } from '../../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../../src/protocol/dss'
import { parseSqlcard, readSqlcaGroup } from '../../../../src/protocol/sql'
import { loadHexFixture } from '../../../helpers/hex-fixtures'

const options = { littleEndian: true, codec: getCodec(1208) }

function sqlcards(fixture: string) {
  return decodeDssFrames(loadHexFixture(fixture, 'recv'))
    .flatMap((d) => readDdmObjects(d.payload))
    .filter((o) => o.codePoint === CP.SQLCARD)
    .map((o) => o.data)
}

const recordedSqlcard = () => sqlcards('session/connect-usridpwd.hex')[0]!

/** SQLCAGRP with a null SQLCAXGRP: code, state, proc, then the diagnostics group. */
function minimalCa(diag: number[]) {
  return Buffer.concat([
    Buffer.from([0, 0x64, 0, 0, 0]),
    Buffer.from('02000SQLRI01F'),
    Buffer.from([0xff, ...diag]),
  ])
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
      Buffer.from([0xff, 0xff]),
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

  it('reads the error SQLCAs IBM clients get', () => {
    const syntax = sqlcards('recorded/error-syntax.hex')
      .map((d) => parseSqlcard(d, options))
      .find((ca) => ca && ca.sqlcode < 0)!
    expect(syntax).toMatchObject({ sqlcode: -104, sqlstate: '42601' })
    expect(syntax.tokens).toEqual(['SELEC', 'BEGIN-OF-STATEMENT', 'SELECT'])
    const table = sqlcards('recorded/error-undefined-table.hex').map((d) =>
      parseSqlcard(d, options),
    )
    const missing = table.find((ca) => ca && ca.sqlcode < 0)!
    expect(missing).toMatchObject({ sqlcode: -204, sqlstate: '42704' })
    expect(missing.tokens).toEqual(['DB2NODE.NO_SUCH_TABLE'])
  })

  it('reads the row count of an INSERT', () => {
    const cards = sqlcards('recorded/execute-immediate.hex').map((d) => parseSqlcard(d, options))
    expect(cards.some((ca) => ca?.sqlerrd[2] === 2)).toBe(true)
  })

  it('reads an SQLCA at an offset and says where it ends', () => {
    const card = recordedSqlcard()
    const data = Buffer.concat([Buffer.from([1, 2, 3]), card, Buffer.from([9])])
    const { sqlca, end } = readSqlcaGroup(data, 3, options)
    expect(sqlca?.rdbName).toBe('TESTDB')
    expect(end).toBe(3 + card.length)
    expect(readSqlcaGroup(Buffer.from([7, 0xff]), 1, options)).toEqual({ sqlca: undefined, end: 2 })
  })

  it('rejects bytes after the SQLCA', () => {
    expect(() => parseSqlcard(Buffer.from([0xff, 0]), options)).toThrow(/1 bytes after/)
  })

  it('reads statement diagnostics (SQLDIAGSTT)', () => {
    const stt = Buffer.alloc(60)
    stt.writeInt32LE(3, 0) // function code
    stt.writeInt32LE(7, 4) // cost
    stt.writeInt32LE(1, 8) // last row
    stt.writeBigInt64LE(42n, 28) // row count
    const data = minimalCa([0x00, 0x00, ...stt, 0xff, 0xff])
    const ca = parseSqlcard(data, options)!
    expect(ca.sqlcode).toBe(100)
    expect(ca.diagnostics).toEqual({ functionCode: 3, costEstimate: 7, lastRow: 1, rowCount: 42n })
  })

  it('accepts a diagnostics group with every part null', () => {
    expect(parseSqlcard(minimalCa([0x00, 0xff, 0xff, 0xff]), options)?.diagnostics).toBeUndefined()
  })

  it('refuses condition rows it cannot size', () => {
    expect(() => parseSqlcard(minimalCa([0x00, 0xff, 0x00, 0x00, 0x01]), options)).toThrow(
      /SQLDIAGCI/,
    )
  })
})
