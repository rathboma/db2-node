import { describe, expect, it } from 'vitest'
import { Db2ProtocolError } from '../../../../src/errors'
import { drdaTypeName, fieldDescriptor, parseRowDescriptor } from '../../../../src/protocol/fdoca'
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
    expect(() => parseRowDescriptor(hex('0778000501010c'))).toThrow(/triplet type X'78'/)
    expect(() => parseRowDescriptor(hex('0676d0990004'))).toThrow(/data type X'99'/)
    expect(() => parseRowDescriptor(hex('0676d00300040676d0030004'))).toThrow(/second/)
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
