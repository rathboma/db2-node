import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2ProtocolError } from '../../../../src/errors'
import { LobReference, parseRowDescriptor } from '../../../../src/protocol/fdoca'
import { RowDecoder } from '../../../../src/protocol/sql'
import { hex } from '../../../helpers/ddm-build'

// Db2 11.5.8 with DYNDTAFMT (SMLDTASZ 12 KiB, MEDDTASZ 1 MiB), recorded:
// SELECT ID, B, C FROM LOBP ORDER BY ID, with B BLOB and C CLOB holding
// 0, 5, 40,000 and 3,000,000 bytes. LOB status X'01' is inline, X'02' is
// EXTDTA after the row, X'03' a progressive reference.
const QRYDSC = hex(
  '0c 76 d0 02 00 04 c9 80 09 cf 80 09 09 71 e0 54 00 01 d0 00 01 06 71 f0 e0 00 00',
)
const QRYDTA = hex(`
  ff 00 00 00 00 00 00 01 00 00 00 00 00 00 00 00 00 01 00 00 00 00 00 00 00 00
  ff 00 01 00 00 00 00 01 00 00 00 00 00 00 00 05 00 07 0e 15 1c
     00 01 00 00 00 00 00 00 00 05 61 62 63 64 65
  ff 00 02 00 00 00 00 02 00 00 00 00 00 00 9c 40 00 02 00 00 00 00 00 00 9c 40
  ff 00 03 00 00 00 00 03 00 00 00 00 00 2d c6 c0 ff ff ff ff 22 41 3e 3a
     00 03 00 00 00 00 00 2d c6 c0 fe ff ff ff 23 41 3e 3a`)

const options = {
  littleEndian: true,
  ccsids: { sbc: 1208, dbc: 1200, mbc: 1208 },
  sqlcaCodec: getCodec(1208),
}

describe('RowDecoder with the dynamic LOB format', () => {
  it('reads inline values, EXTDTA values and progressive references (recorded)', () => {
    const decoder = new RowDecoder(parseRowDescriptor([QRYDSC]), options)
    decoder.pushQrydta(QRYDTA)
    // Rows wait for the EXTDTA of row 2; row 3 holds references and waits for nothing.
    expect(decoder.takeRows()).toHaveLength(2)
    decoder.pushExtdta(Buffer.concat([Buffer.of(0), Buffer.alloc(40_000, 1)]))
    decoder.pushExtdta(Buffer.concat([Buffer.of(0), Buffer.alloc(40_000, 0x61)]))
    const rows = decoder.takeRows()
    decoder.finish()
    expect(rows[0]).toEqual([2, Buffer.alloc(40_000, 1), 'a'.repeat(40_000)])
    const [id, b, c] = rows[1]!
    expect(id).toBe(3)
    expect(b).toBeInstanceOf(LobReference)
    expect(b).toMatchObject({ length: 3_000_000, reference: hex('ffffffff22413e3a') })
    expect(c).toMatchObject({ length: 3_000_000, reference: hex('feffffff23413e3a') })
  })

  it('reads the inline rows before them', () => {
    const decoder = new RowDecoder(parseRowDescriptor([QRYDSC]), options)
    decoder.pushQrydta(QRYDTA)
    expect(decoder.takeRows()).toEqual([
      [0, Buffer.alloc(0), ''],
      [1, hex('00070e151c'), 'abcde'],
    ])
  })

  it('refuses a status it does not know, and a reference without a length', () => {
    const bad = (status: string) =>
      new RowDecoder(parseRowDescriptor([QRYDSC]), options).pushQrydta(
        hex(`ff 00 01 00 00 00 00 ${status} ff 00`),
      )
    expect(() => bad('04 00 00 00 00 00 00 00 01')).toThrow(Db2ProtocolError)
    expect(() => bad('03 ff ff ff ff ff ff ff ff')).toThrow(/needs a known length/)
  })
})
