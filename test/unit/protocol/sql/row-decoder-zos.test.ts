import { describe, expect, it } from 'vitest'
import { Db2Error } from '../../../../src/errors'
import { parseRowDescriptor } from '../../../../src/protocol/fdoca'
import { RowDecoder } from '../../../../src/protocol/sql'
import { buildServerProfile, sqlContext } from '../../../../src/session'
import { CP, fixtureObjects, received } from '../../../helpers/recorded-objects'

// A Db2 for z/OS style reply, decoded the way the statement layer does:
// the server profile from ACCRDBRM decides byte order, float format and
// CCSIDs, and late descriptors give single columns their own CCSID.

const zosProfile = buildServerProfile(
  {
    extnam: undefined,
    srvnam: undefined,
    srvclsnm: 'QDB2',
    srvrlslv: undefined,
    managers: new Map(),
  },
  {
    svrcod: 0,
    prdid: 'DSN12015',
    typdefnam: 'QTDSQL370',
    typdefovr: { sbc: 37 },
    crrtkn: undefined,
    rdbinttkn: undefined,
    pkgdftcst: undefined,
    usrid: undefined,
  },
  500,
  'DSNLOC1',
)

function decode(file: string) {
  const objects = fixtureObjects(file)
  const decoder = new RowDecoder(parseRowDescriptor(received(objects, CP.QRYDSC)), {
    ...sqlContext(zosProfile).rows,
  })
  const sqlcas = received(objects, CP.QRYDTA).flatMap((d) => decoder.pushQrydta(d))
  decoder.finish()
  return { rows: decoder.takeRows(), sqlcas }
}

describe('z/OS-style query data (QTDSQL370, EBCDIC)', () => {
  it('reads the server profile as big-endian with hexadecimal floats', () => {
    expect(zosProfile).toMatchObject({ product: 'ZOS', littleEndian: false, hexFloat: true })
  })

  it('decodes big-endian numbers, HFP floats, EBCDIC text and per-column CCSIDs', () => {
    const { rows } = decode('zos/query-ebcdic.hex')
    expect(rows).toEqual([
      [
        42,
        1.5,
        '12345.67',
        'Hello',
        'héllo €',
        '2024-02-29',
        '13:45:30',
        7,
        'Grüße',
        Buffer.from([1, 2]),
      ],
      [-7, null, '-0.50', null, null, null, null, null, null, null],
    ])
  })

  it('reads the end-of-data row SQLCA in EBCDIC and big-endian', () => {
    const { sqlcas } = decode('zos/query-ebcdic.hex')
    expect(sqlcas).toHaveLength(1)
    expect(sqlcas[0]).toMatchObject({
      row: 2,
      sqlca: { sqlcode: 100, sqlstate: '02000', sqlerrproc: 'DSNXRFF', rdbName: 'DSNLOC1' },
    })
  })

  it('still sends statement text in UTF-8 and parameters little-endian', () => {
    const ctx = sqlContext(zosProfile)
    expect(ctx.sqlCodec.ccsid).toBe(1208)
    expect(ctx.sqlMixed).toBe(true)
    expect(ctx.parameters.littleEndian).toBe(true)
    expect(ctx.reply.sqlcard).toMatchObject({ littleEndian: false })
    expect(ctx.reply.sqlcard.codec.ccsid).toBe(37)
  })

  it('keeps running statements when the server CCSID has no codec', () => {
    const japanese = { ...zosProfile, ccsids: { sbc: 290, dbc: 300, mbc: 930 } }
    const ctx = sqlContext(japanese)
    expect(ctx.rows.sqlcaCodec.ccsid).toBe(37)
    expect(ctx.reply.sqlcard.mixedCodec?.ccsid).toBe(37)
    const ibmi = {
      ...zosProfile,
      product: 'IBMI' as const,
      ccsids: { sbc: 65535, dbc: undefined, mbc: undefined },
    }
    expect(sqlContext(ibmi).rows.sqlcaCodec.ccsid).toBe(37)
  })

  it('accepts an unknown column CCSID and fails only when the column is read', () => {
    // An SDA naming CCSID 930 (Japanese mixed EBCDIC), which the driver cannot decode.
    const layout = parseRowDescriptor(
      Buffer.from('077800010101 3f 0c708111000003a201007fff 0676d0810004'.replace(/ /g, ''), 'hex'),
    )
    const decoder = new RowDecoder(layout, sqlContext(zosProfile).rows)
    expect(() => decoder.pushQrydta(Buffer.from('ff00000002c1c2', 'hex'))).toThrow(Db2Error)
  })
})
