import { describe, expect, it } from 'vitest'
import { connectSqlcaCodec, sqlcaCodec } from '../../../src/session/sqlca-codec'

describe('sqlcaCodec', () => {
  it('uses the server CCSID when it has a codec', () => {
    expect(sqlcaCodec(273, false).ccsid).toBe(273)
    expect(sqlcaCodec(1208, true).ccsid).toBe(1208)
  })

  it('falls back to EBCDIC 37 on big-endian servers and UTF-8 otherwise', () => {
    expect(sqlcaCodec(290, false).ccsid).toBe(37)
    expect(sqlcaCodec(65535, false).ccsid).toBe(37)
    expect(sqlcaCodec(65535, true).ccsid).toBe(1208)
  })
})

describe('connectSqlcaCodec', () => {
  it('reads LUW server classes as UTF-8 and others as EBCDIC', () => {
    expect(connectSqlcaCodec('QDB2/LINUXX8664').ccsid).toBe(1208)
    expect(connectSqlcaCodec('QDB2/AIX64').ccsid).toBe(1208)
    expect(connectSqlcaCodec(undefined).ccsid).toBe(1208)
    expect(connectSqlcaCodec('QDB2').ccsid).toBe(37)
    expect(connectSqlcaCodec('QAS').ccsid).toBe(37)
  })
})
