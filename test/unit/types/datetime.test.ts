import { describe, expect, it } from 'vitest'
import {
  decodeDate,
  decodeTime,
  decodeTimestamp,
  decodeTimestampTz,
  encodeDate,
  encodeTime,
  encodeTimestamp,
  encodeTimestampTz,
  timestampLength,
  timestampScale,
} from '../../../src/types'

describe('dates and times', () => {
  it('builds local Dates on days that were DST changes in 2000 but not in that year', () => {
    const tz = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      const d = decodeTimestamp('2024-04-02-02.30.00', 'date') as Date
      expect([d.getHours(), d.getMinutes()]).toEqual([2, 30])
      expect((decodeDate('0012-04-02', 'date') as Date).getFullYear()).toBe(12)
    } finally {
      if (tz === undefined) delete process.env.TZ
      else process.env.TZ = tz
    }
  })

  it('decodes to SQL-style strings', () => {
    expect(decodeDate('2024-02-29', 'string')).toBe('2024-02-29')
    expect(decodeTime('13.45.30')).toBe('13:45:30')
    expect(decodeTimestamp('2024-02-29-13.45.30.123456789012', 'string')).toBe(
      '2024-02-29 13:45:30.123456789012',
    )
    expect(decodeTimestamp('2024-02-29-13.45.30', 'string')).toBe('2024-02-29 13:45:30')
  })

  it('reads the USA, EUR and JIS formats a z/OS or IBM i server may send', () => {
    expect(decodeDate('02/29/2024', 'string')).toBe('2024-02-29')
    expect(decodeDate('29.02.2024', 'string')).toBe('2024-02-29')
    expect(decodeDate('29.02.2024', 'date')).toEqual(new Date(2024, 1, 29))
    expect(decodeTime('13:45:30')).toBe('13:45:30')
    expect(decodeTime('01:45 PM')).toBe('13:45:00')
    expect(decodeTime('12:05 AM')).toBe('00:05:00')
    expect(decodeTime('12:05 PM')).toBe('12:05:00')
    expect(decodeTime('00:00 AM')).toBe('00:00:00')
  })

  it('decodes to local Dates on request', () => {
    expect(decodeDate('2024-02-29', 'date')).toEqual(new Date(2024, 1, 29))
    expect(decodeTimestamp('2024-02-29-13.45.30.123999', 'date')).toEqual(
      new Date(2024, 1, 29, 13, 45, 30, 123),
    )
    expect((decodeDate('0001-01-01', 'date') as Date).getFullYear()).toBe(1)
  })

  it('encodes Dates in local time', () => {
    const d = new Date(2024, 1, 29, 13, 45, 30, 7)
    expect(encodeDate(d)).toBe('2024-02-29')
    expect(encodeTime(d)).toBe('13.45.30')
    expect(encodeTimestamp(d, 6)).toBe('2024-02-29-13.45.30.007000')
    expect(encodeTimestamp(d, 0)).toBe('2024-02-29-13.45.30')
  })

  it('encodes strings in SQL, ISO and Db2 forms', () => {
    expect(encodeDate('2024-02-29 10:00:00')).toBe('2024-02-29')
    expect(encodeTime('09:05')).toBe('09.05.00')
    expect(encodeTime('09.05.07')).toBe('09.05.07')
    expect(encodeTimestamp('2024-02-29T13:45:30.5', 3)).toBe('2024-02-29-13.45.30.500')
    expect(encodeTimestamp('2024-02-29-13.45.30.123456789012', 12)).toBe(
      '2024-02-29-13.45.30.123456789012',
    )
    expect(encodeTimestamp('2024-02-29', 0)).toBe('2024-02-29-00.00.00')
  })

  it('refuses what is not a date or time', () => {
    expect(() => encodeDate('29/02/2024')).toThrow(TypeError)
    expect(() => encodeTime(1234)).toThrow(TypeError)
    expect(() => encodeTimestamp('now', 6)).toThrow(TypeError)
    expect(() => encodeDate(new Date(NaN))).toThrow(RangeError)
  })

  it('relates TIMESTAMP length and scale', () => {
    expect([timestampLength(0), timestampLength(6), timestampLength(12)]).toEqual([19, 26, 32])
    expect([timestampScale(19), timestampScale(26), timestampScale(32)]).toEqual([0, 6, 12])
  })
})

describe('TIMESTAMP WITH TIME ZONE', () => {
  it('decodes to the SQL form with its zone, or to the instant', () => {
    expect(decodeTimestampTz('2024-02-29-13.45.30.123456+05:30', 'string')).toBe(
      '2024-02-29 13:45:30.123456+05:30',
    )
    expect(decodeTimestampTz('2024-02-29-13.45.30-08:00', 'string')).toBe(
      '2024-02-29 13:45:30-08:00',
    )
    expect(decodeTimestampTz('2024-02-29-13.45.30.123456+05:30', 'date')).toEqual(
      new Date('2024-02-29T08:15:30.123Z'),
    )
  })

  it('encodes a Date in UTC and passes strings through', () => {
    expect(encodeTimestampTz(new Date('2024-02-29T13:45:30.25Z'))).toBe(
      '2024-02-29-13.45.30.250+00:00',
    )
    expect(encodeTimestampTz(' 2024-02-29 13:45:30+01:00 ')).toBe('2024-02-29 13:45:30+01:00')
    expect(() => encodeTimestampTz(new Date(NaN))).toThrow(RangeError)
    expect(() => encodeTimestampTz(5)).toThrow(TypeError)
  })
})
