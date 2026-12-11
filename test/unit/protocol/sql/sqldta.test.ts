import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { CP, readDdmObjects, readParameters } from '../../../../src/protocol/ddm'
import { drdaTypeName, parseRowDescriptor } from '../../../../src/protocol/fdoca'
import {
  RowDecoder,
  encodeSqldta,
  parameterField,
  parseSqldard,
} from '../../../../src/protocol/sql'
import type { ColumnDescriptor } from '../../../../src/protocol/sql'
import { typed } from '../../../../src/types'
import { received, recordedObjects, sent } from '../../../helpers/recorded-objects'

const le = { littleEndian: true }

/** Decode SQLDTA back into values with the row decoder, as a server would read it. */
function roundTrip(values: unknown[], described?: ColumnDescriptor[]) {
  const { sqldta, extdta } = encodeSqldta(values, described, le)
  const [obj] = readDdmObjects(sqldta)
  const [fdodsc, fdodta] = readParameters(obj!)
  expect([fdodsc!.codePoint, fdodta!.codePoint]).toEqual([CP.FDODSC, CP.FDODTA])
  const decoder = new RowDecoder(parseRowDescriptor(fdodsc!.data), {
    littleEndian: true,
    ccsids: { sbc: 1208, dbc: 1208, mbc: 1208 },
    sqlcaCodec: getCodec(1208),
  })
  // FDODTA is a row without the row SQLCA: add a null one in front.
  decoder.pushQrydta(Buffer.concat([Buffer.of(0xff), fdodta!.data]))
  for (const e of extdta as Buffer[]) decoder.pushExtdta(readDdmObjects(e)[0]!.data)
  decoder.finish()
  return decoder.takeRows()[0]
}

describe('encodeSqldta', () => {
  it('sends what the recorded, server-accepted request sent', () => {
    const objects = recordedObjects('driver-parameters')
    const [, input] = received(objects, CP.SQLDARD)
    const described = parseSqldard(input!, { littleEndian: true, codec: getCodec(1208) }).columns
    const values = [
      -42,
      'naïve ☃',
      typed('DECIMAL', '-12345.678', { precision: 15, scale: 3 }),
      typed('DECFLOAT', '-1.5E-100'),
      '2024-02-29 13:45:30.123456789012',
      Buffer.from('00ff', 'hex'),
      0.1,
      typed('CLOB', 'lob ☃'),
    ]
    const { sqldta, extdta } = encodeSqldta(values, described, le)
    expect(readDdmObjects(sqldta)[0]!.data).toEqual(sent(objects, CP.SQLDTA)[0])
    expect((extdta as Buffer[]).map((e) => readDdmObjects(e)[0]!.data)).toEqual(
      sent(objects, CP.EXTDTA),
    )
  })

  it('round-trips values of every inferred type, nulls included', () => {
    const date = new Date(2024, 1, 29, 13, 45, 30, 123)
    expect(
      roundTrip([
        1,
        2 ** 40,
        1.5,
        12n,
        true,
        'text ☃',
        Buffer.from('ab', 'hex'),
        null,
        undefined,
        date,
      ]),
    ).toEqual([
      1,
      String(2 ** 40),
      1.5,
      '12',
      1,
      'text ☃',
      Buffer.from('ab', 'hex'),
      null,
      null,
      '2024-02-29 13:45:30.123',
    ])
  })

  it('round-trips typed values', () => {
    expect(
      roundTrip([
        typed('DECIMAL', 12.5),
        typed('DECIMAL', '-1.25', { precision: 5, scale: 3 }),
        typed('DECFLOAT', 'NaN', { digits: 16 }),
        typed('SMALLINT', '7'),
        typed('BIGINT', 1),
        typed('REAL', 1.1),
        typed('DATE', '2024-02-29'),
        typed('TIME', '13:45'),
        typed('TIMESTAMP', '2024-02-29 13:45:30', { scale: 0 }),
        typed('BOOLEAN', 0),
        typed('VARBINARY', Buffer.from('01', 'hex')),
        typed('BLOB', Buffer.from('02', 'hex')),
        typed('XML', '<a/>'),
        typed('VARCHAR', null),
      ]),
    ).toEqual([
      '12.5',
      '-1.250',
      'NaN',
      7,
      '1',
      1.1,
      '2024-02-29',
      '13:45:00',
      '2024-02-29 13:45:30',
      false,
      Buffer.from('01', 'hex'),
      Buffer.from('02', 'hex'),
      '<a/>',
      null,
    ])
  })

  it('sends values longer than 32767 bytes as LOBs in EXTDTA', () => {
    const long = 'x'.repeat(40000)
    const { fields, extdta } = encodeSqldta([long, Buffer.alloc(40000)], undefined, le)
    expect(fields.map((f) => drdaTypeName(f.drdaType))).toEqual(['LOBCMIXED', 'LOBBYTES'])
    expect(extdta).toHaveLength(2)
    expect(roundTrip([long])).toEqual([long])
  })

  it('follows NGDA with continuation triplets past 84 parameters', () => {
    const values = Array.from({ length: 100 }, (_, i) => i)
    expect(roundTrip(values)).toEqual(values)
  })

  it('converts values to the described types', () => {
    const d = (sqlType: number, extra: Partial<ColumnDescriptor> = {}) =>
      ({ sqlType, length: 4, precision: 0, scale: 0, ccsid: 1208, ...extra }) as ColumnDescriptor
    const described = [
      d(500),
      d(496),
      d(492),
      d(480, { length: 4 }),
      d(484, { precision: 7, scale: 2 }),
      d(996, { length: 8 }),
      d(2436),
      d(384),
      d(388),
      d(392, { length: 26 }),
      d(452, { ccsid: 0 }),
      d(908),
      d(448),
      d(988),
    ]
    expect(
      roundTrip(
        [
          '1',
          '2',
          3,
          '1.5',
          4,
          '5.5',
          true,
          '2024-01-02',
          '03:04:05',
          '2024-01-02 03:04:05',
          Buffer.of(1),
          Buffer.of(2),
          7,
          '<x/>',
        ],
        described,
      ),
    ).toEqual([
      1,
      2,
      '3',
      1.5,
      '4.00',
      '5.5',
      true,
      '2024-01-02',
      '03:04:05',
      '2024-01-02 03:04:05.000000',
      Buffer.of(1),
      Buffer.of(2),
      '7',
      '<x/>',
    ])
  })

  it('names the parameter that cannot be converted', () => {
    expect(() =>
      encodeSqldta(
        [1, 'abc'],
        [{ sqlType: 496 } as ColumnDescriptor, { sqlType: 496 } as ColumnDescriptor],
        le,
      ),
    ).toThrow(/parameter 2: string "abc" is not an integer/)
    expect(() => encodeSqldta([1], [], le)).toThrow(/0 parameters, 1 values/)
  })

  it('checks DECIMAL precision and scale, naming the parameter', () => {
    expect(() => encodeSqldta([typed('DECIMAL', '0.' + '1'.repeat(40))], undefined, le)).toThrow(
      /parameter 1: 40 fraction digits do not fit DECIMAL\(31\)/,
    )
    expect(() => encodeSqldta([typed('DECIMAL', 1, { precision: 32 })], undefined, le)).toThrow(
      /precision 32/,
    )
    expect(() =>
      encodeSqldta([typed('DECIMAL', 1, { precision: 5, scale: 6 })], undefined, le),
    ).toThrow(/scale 6/)
    expect(() => encodeSqldta([typed('DECIMAL', 'abc')], undefined, le)).toThrow(
      /parameter 1: string "abc" is not a decimal/,
    )
  })

  it('sends integers past 2**53 as DOUBLE, and BOOLEAN strings by meaning', () => {
    expect(drdaTypeName(parameterField(1e20).drdaType)).toBe('FLOAT8')
    expect(drdaTypeName(parameterField(2 ** 40).drdaType)).toBe('INTEGER8')
    expect(roundTrip([1e20])).toEqual([1e20])
    expect(roundTrip([typed('BOOLEAN', 'false'), typed('BOOLEAN', 'Y')])).toEqual([false, true])
  })

  it('falls back to the JS type for described types it does not know', () => {
    expect(drdaTypeName(parameterField(5, { sqlType: 972 } as ColumnDescriptor).drdaType)).toBe(
      'INTEGER',
    )
  })
})
