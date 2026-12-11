import { describe, expect, it } from 'vitest'
import {
  DDM_DEFAULT_CCSID,
  UNICODEMGR_REQUEST_LEVEL,
  ddmCodec,
  guessDdmCcsid,
  negotiatedDdmCcsid,
} from '../../../src/encoding'

describe('DDM character data CCSID', () => {
  it('requests UTF-8 from the Unicode manager', () => {
    expect(UNICODEMGR_REQUEST_LEVEL).toBe(1208)
  })

  it('uses UTF-8 when the server accepts UNICODEMGR 1208', () => {
    expect(negotiatedDdmCcsid(1208)).toBe(1208)
    expect(ddmCodec(1208).encode('TESTDB')).toEqualBytes(Buffer.from('TESTDB'))
  })

  it.each([undefined, 0, 1200, 500])('falls back to EBCDIC 500 for level %s', (level) => {
    expect(negotiatedDdmCcsid(level)).toBe(DDM_DEFAULT_CCSID)
    expect(ddmCodec(level).ccsid).toBe(500)
  })

  it('encodes DDM names in EBCDIC before negotiation', () => {
    expect(ddmCodec().encode('TESTDB')).toEqualBytes(
      Buffer.from([0xe3, 0xc5, 0xe2, 0xe3, 0xc4, 0xc2]),
    )
  })

  it('guesses EBCDIC or UTF-8 for EXCSATRD strings', () => {
    expect(guessDdmCcsid(ddmCodec().encode('QDB2/LINUXX8664'))).toBe(500)
    expect(guessDdmCcsid(Buffer.from('QDB2/LINUXX8664'))).toBe(1208)
    expect(guessDdmCcsid(new Uint8Array())).toBe(1208)
  })
})
