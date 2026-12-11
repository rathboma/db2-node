import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../../src/errors'
import {
  charCodec,
  drdaTypeName,
  fieldDescriptor,
  parseRowDescriptor,
} from '../../../../src/protocol/fdoca'
import { CP, received, recordedObjects } from '../../../helpers/recorded-objects'

const hex = (h: string) => Buffer.from(h.replace(/ /g, ''), 'hex')

describe('parseRowDescriptor', () => {
  it('reads the QRYDSC of every seed column (recorded)', () => {
    const layout = parseRowDescriptor(received(recordedObjects('driver-all-types'), CP.QRYDSC))
    expect(layout.fields.map((f) => drdaTypeName(f.drdaType))).toEqual([
      'INTEGER',
      'SMALL',
      'INTEGER',
      'INTEGER8',
      'FLOAT4',
      'FLOAT8',
      'DECIMAL',
      'DECIMAL',
      'DECFLOAT',
      'DECFLOAT',
      'FIXMIXED',
      'VARMIXED',
      'LONGVARMIXED',
      'FIXDBCS',
      'VARDBCS',
      'BINARY',
      'VARBINARY',
      'FIXBYTE',
      'DATE',
      'TIME',
      'TIMESTAMP',
      'TIMESTAMP',
      'SMALL',
      'LOBBYTES',
      'LOBCMIXED',
      'LOBCDBCS',
      'XML',
    ])
    expect(layout.fields.map((f) => f.nullable)).toEqual([false, ...new Array(26).fill(true)])
    expect(layout.fields[6]).toMatchObject({ kind: 'decimal', precision: 31, scale: 8 })
    expect(layout.fields[23]).toMatchObject({ kind: 'lob', length: 0x8009, charset: 'binary' })
    expect(layout.fields[13]).toMatchObject({ kind: 'fixed', length: 10, charset: 'dbc' })
  })

  it('follows a continuation (CPT) triplet past 84 fields (recorded)', () => {
    const layout = parseRowDescriptor(received(recordedObjects('driver-wide'), CP.QRYDSC))
    expect(layout.fields).toHaveLength(100)
    expect(layout.fields.every((f) => f.kind === 'integer' && !f.nullable)).toBe(true)
  })

  it('joins a descriptor split over several objects', () => {
    const whole = hex('0976d00300040500020671f0e00000')
    expect(parseRowDescriptor([whole.subarray(0, 4), whole.subarray(4)]).fields).toHaveLength(2)
  })

  it('refuses malformed and unsupported triplets', () => {
    expect(() => parseRowDescriptor(hex('0976d003000405'))).toThrow(Db2ProtocolError)
    expect(() => parseRowDescriptor(hex('0276'))).toThrow(Db2ProtocolError)
    expect(() => parseRowDescriptor(hex('0776d0030004ff'))).toThrow(/3 bytes each/)
    expect(() => parseRowDescriptor(hex('0c7001300000002501000020'))).toThrow(/without an MDD/)
    expect(() => parseRowDescriptor(hex('0571000000'))).not.toThrow()
    expect(() => parseRowDescriptor(hex('0676d0990004'))).toThrow(/data type X'99'/)
    expect(() => parseRowDescriptor(hex('0676d00300040676d0030004'))).toThrow(/second/)
  })
})

describe('late environmental descriptors (MDD + SDA)', () => {
  // MDD: 07 78 00, class, type, reference type, DRDA type. SDA: 0C 70 LID,
  // FD:OCA type, CCSID (4 bytes), character size, mode, length (2 bytes).
  const mdd = (drdaType: string) => `0778000101 01${drdaType}`
  const sda = (lid: string, ccsid: string) => `0c70${lid}11${ccsid}0100 7fff`

  it('gives fields that name an SDA its CCSID and the MDD type', () => {
    const layout = parseRowDescriptor(
      hex(
        mdd('3f') +
          sda('81', '00000025') + // LID 81: nullable VARMIXED, CCSID 37
          mdd('31') +
          sda('82', '0000ffff') + // LID 82: nullable FIXSBCS, binary
          '0778000105 01d0' + // MDD labelling the group, no SDA
          '0c76d0' +
          '810020' +
          '820004' +
          '030004' + // three fields
          '0778000106 01e0' +
          '0671e0000000',
      ),
    )
    expect(layout.fields[0]).toMatchObject({
      kind: 'varying',
      charset: 'mbc',
      nullable: true,
      ccsid: 37,
      length: 32,
    })
    expect(layout.fields[1]).toMatchObject({ kind: 'fixed', charset: 'binary', length: 4 })
    expect(layout.fields[2]).toMatchObject({ kind: 'integer', nullable: true })
    expect(layout.fields[2]!.ccsid).toBeUndefined()
  })

  it('keeps a 65535 CCSID on DBCS fields, which then fail when read', () => {
    const layout = parseRowDescriptor(hex(mdd('39') + sda('83', '0000ffff') + '0676d0830004'))
    expect(layout.fields[0]).toMatchObject({ charset: 'dbc', ccsid: 65535 })
    const ccsids = { sbc: 1208, dbc: 1200, mbc: 1208 }
    expect(() => charCodec(layout.fields[0]!, ccsids)).toThrow(/65535/)
  })

  it('ignores the CCSID of non-character fields', () => {
    const layout = parseRowDescriptor(hex(mdd('03') + sda('84', '00000025') + '0676d0840004'))
    expect(layout.fields[0]).toMatchObject({ kind: 'integer', charset: 'binary' })
    expect(layout.fields[0]!.ccsid).toBeUndefined()
  })
})

describe('fieldDescriptor', () => {
  it('splits DECIMAL length into precision and scale', () => {
    expect(fieldDescriptor(0x0f, 0x1f08)).toMatchObject({ precision: 31, scale: 8, nullable: true })
  })
  it('names unknown codes in hex', () => {
    expect(drdaTypeName(0x99)).toBe("X'99'")
  })
})

describe('fieldDescriptor lengths', () => {
  it('refuses lengths the cell decoders cannot read', () => {
    for (const [type, length] of [
      [0x0a, 2], // FLOAT8 of 2 bytes
      [0x02, 3], // INTEGER of 3 bytes
      [0xba, 4], // DECFLOAT of 4 bytes
      [0xbe, 2], // BOOLEAN of 2 bytes
      [0x0e, 0x2001], // DECIMAL(32, 1)
      [0x0e, 0x0506], // DECIMAL(5, 6)
      [0xc8, 0x0009], // LOB without X'8000'
      [0xc8, 0x800a], // LOB placeholder past 9 bytes
    ] as const) {
      expect(() => fieldDescriptor(type, length), `${type}/${length}`).toThrow(Db2ProtocolError)
    }
    expect(fieldDescriptor(0xc8, 0x8009).kind).toBe('lob')
  })
})
