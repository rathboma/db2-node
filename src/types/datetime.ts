import { describe } from './integer'
import type { TypeOptions } from './options'

// DATE, TIME and TIMESTAMP travel as characters: DATE `yyyy-mm-dd`, TIME
// `hh.mm.ss` and TIMESTAMP `yyyy-mm-dd-hh.mm.ss[.f...]` with 0-12 fraction
// digits (Db2's ISO formats in DRDA). The driver returns SQL-style strings
// so that values read back and print the way people write them.
//
// In case a server sends DATE and TIME in its installation's default format
// instead (Db2 for z/OS DATE/TIME in DSNHDECP, IBM i job date format; not
// yet seen on a live server), USA `mm/dd/yyyy` and `hh:mm AM`, EUR
// `dd.mm.yyyy` and `hh.mm.ss` and JIS `yyyy-mm-dd` and `hh:mm:ss` are read
// into the ISO forms. USA times have no seconds, and USA `12:00 AM` reads
// as midnight (00:00:00), never 24:00:00. TIMESTAMP has one format everywhere.

const USA_DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/
const EUR_DATE = /^(\d{2})\.(\d{2})\.(\d{4})$/
const USA_TIME = /^(\d{2}):(\d{2}) ([AP])M$/

/** DATE as `yyyy-mm-dd` (or a local `Date`), from any Db2 date format. */
export function decodeDate(text: string, mode: TypeOptions['dates']): string | Date {
  const m = USA_DATE.exec(text) ?? EUR_DATE.exec(text)
  const iso = !m
    ? text
    : m.input.includes('/')
      ? `${m[3]}-${m[1]}-${m[2]}`
      : `${m[3]}-${m[2]}-${m[1]}`
  if (mode === 'date') return localDate(iso, '00:00:00')
  return iso
}

/** TIME as `hh:mm:ss`, from any Db2 time format. TIME stays a string in every mode. */
export function decodeTime(text: string): string {
  const usa = USA_TIME.exec(text)
  if (usa) {
    // 12:00 AM is midnight and 12:00 PM noon; Db2 writes midnight as 00:00 AM too.
    const h = (Number(usa[1]) % 12) + (usa[3] === 'P' ? 12 : 0)
    return `${pad(h)}:${usa[2]}:00`
  }
  return text.replace(/\./g, ':')
}

/** `yyyy-mm-dd-hh.mm.ss.ffffff` to `yyyy-mm-dd hh:mm:ss.ffffff`, or a local `Date`. */
export function decodeTimestamp(text: string, mode: TypeOptions['dates']): string | Date {
  const date = text.slice(0, 10)
  const time = text.slice(11, 19).replace(/\./g, ':')
  const fraction = text.slice(19)
  if (mode === 'date') return localDate(date, time, fraction.slice(1))
  return `${date} ${time}${fraction}`
}

/**
 * TIMESTAMP WITH TIME ZONE `yyyy-mm-dd-hh.mm.ss.ffffff+hh:mm` to
 * `yyyy-mm-dd hh:mm:ss.ffffff+hh:mm`, or with `date` the `Date` of that
 * instant (fraction cut to milliseconds).
 */
export function decodeTimestampTz(text: string, mode: TypeOptions['dates']): string | Date {
  const zone = text.slice(-6)
  const local = decodeTimestamp(text.slice(0, -6), 'string') as string
  if (mode === 'string') return local + zone
  const [date, time = '00:00:00.000'] = local.split(' ') as [string, string?]
  const ms = (time.split('.')[1] ?? '').padEnd(3, '0').slice(0, 3)
  return new Date(`${date}T${time.slice(0, 8)}.${ms}${zone}`)
}

/**
 * TIMESTAMP WITH TIME ZONE parameter: a `Date` (sent in UTC) or a string
 * with an optional `Z` or `±hh:mm` zone (Db2 accepts its own and ISO forms).
 */
export function encodeTimestampTz(value: unknown): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new RangeError('invalid Date')
    const iso = value.toISOString()
    return `${iso.slice(0, 10)}-${iso.slice(11, 23).replace(/:/g, '.')}+00:00`
  }
  if (typeof value === 'string') return value.trim()
  throw new TypeError(`${describe(value)} is not a timestamp with time zone`)
}

function localDate(date: string, time: string, fraction = ''): Date {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number]
  const [h, mi, s] = time.split(':').map(Number) as [number, number, number]
  const ms = Number(fraction.padEnd(3, '0').slice(0, 3))
  const out = new Date(y, mo - 1, d, h, mi, s, ms)
  // The constructor reads years 0-99 as 1900-1999.
  if (y < 100) out.setFullYear(y, mo - 1, d)
  return out
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

const TIME_TEXT = /^(\d{2})[:.](\d{2})(?:[:.](\d{2}))?$/
const TIMESTAMP_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T-](\d{2})[:.](\d{2})(?:[:.](\d{2})(?:[.,](\d{1,12}))?)?)?$/

/** DATE parameter: a `Date` (local date) or `yyyy-mm-dd`. */
export function encodeDate(value: unknown): string {
  if (value instanceof Date) {
    checkValid(value)
    return `${pad(value.getFullYear(), 4)}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
  }
  if (typeof value === 'string') {
    const m = TIMESTAMP_TEXT.exec(value.trim())
    if (m) return `${m[1]}-${m[2]}-${m[3]}`
  }
  throw new TypeError(`${describe(value)} is not a date (yyyy-mm-dd or Date)`)
}

/** TIME parameter: a `Date` (local time) or `hh:mm[:ss]`, sent as `hh.mm.ss`. */
export function encodeTime(value: unknown): string {
  if (value instanceof Date) {
    checkValid(value)
    return `${pad(value.getHours())}.${pad(value.getMinutes())}.${pad(value.getSeconds())}`
  }
  if (typeof value === 'string') {
    const m = TIME_TEXT.exec(value.trim())
    if (m) return `${m[1]}.${m[2]}.${m[3] ?? '00'}`
  }
  throw new TypeError(`${describe(value)} is not a time (hh:mm:ss or Date)`)
}

/**
 * TIMESTAMP parameter with `scale` fraction digits (0-12): a `Date` (local
 * time, millisecond precision) or a string such as `2024-02-29 13:45:30.123`,
 * the ISO `T` form, or Db2's `2024-02-29-13.45.30.123456`. Sent in Db2 form.
 */
export function encodeTimestamp(value: unknown, scale: number): string {
  let parts: [string, string, string, string, string, string, string]
  if (value instanceof Date) {
    checkValid(value)
    parts = [
      pad(value.getFullYear(), 4),
      pad(value.getMonth() + 1),
      pad(value.getDate()),
      pad(value.getHours()),
      pad(value.getMinutes()),
      pad(value.getSeconds()),
      pad(value.getMilliseconds(), 3),
    ]
  } else {
    const m = typeof value === 'string' ? TIMESTAMP_TEXT.exec(value.trim()) : null
    if (!m) throw new TypeError(`${describe(value)} is not a timestamp`)
    parts = [m[1]!, m[2]!, m[3]!, m[4] ?? '00', m[5] ?? '00', m[6] ?? '00', m[7] ?? '']
  }
  const [y, mo, d, h, mi, s, f] = parts
  const fraction = scale > 0 ? `.${f.padEnd(scale, '0').slice(0, scale)}` : ''
  return `${y}-${mo}-${d}-${h}.${mi}.${s}${fraction}`
}

function checkValid(d: Date) {
  if (Number.isNaN(d.getTime())) throw new RangeError('invalid Date')
}

/** Characters a TIMESTAMP with `scale` fraction digits takes on the wire. */
export const timestampLength = (scale: number) => (scale > 0 ? 20 + scale : 19)

/** Fraction digits of a TIMESTAMP from its wire length. */
export const timestampScale = (length: number) => (length > 19 ? length - 20 : 0)
