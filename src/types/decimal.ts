import { describe } from './integer'

// DECIMAL and NUMERIC. DRDA sends both as packed decimal (FD:OCA type
// DECIMAL): two digits per byte, most significant first, and a sign in the
// last nibble (C or F positive, D or B negative). A precision p takes
// floor(p / 2) + 1 bytes; an even precision leaves the first nibble 0.

export const packedLength = (precision: number) => Math.floor(precision / 2) + 1

/** Decode packed decimal to an exact string with `scale` fraction digits. */
export function decodePacked(b: Uint8Array, at: number, precision: number, scale: number): string {
  const n = packedLength(precision)
  let digits = ''
  for (let i = 0; i < n; i++) {
    const byte = b[at + i]!
    digits += (byte >> 4).toString(16)
    if (i < n - 1) digits += (byte & 0x0f).toString(16)
  }
  const sign = b[at + n - 1]! & 0x0f
  return formatDecimal(sign === 0x0d || sign === 0x0b, digits, scale)
}

/**
 * Decode zoned decimal (one digit per byte in the low nibble, sign in the
 * high nibble of the last byte), which Db2 for i can send for NUMERIC.
 * EBCDIC zones are F (or C) positive and D (or B) negative; ASCII ones
 * (TYPDEFNAM QTDSQLASC) 3 positive and 7 negative.
 */
export function decodeZoned(b: Uint8Array, at: number, precision: number, scale: number): string {
  let digits = ''
  for (let i = 0; i < precision; i++) digits += (b[at + i]! & 0x0f).toString(16)
  const sign = b[at + precision - 1]! >> 4
  return formatDecimal(sign === 0x0d || sign === 0x0b || sign === 0x07, digits, scale)
}

function formatDecimal(negative: boolean, digits: string, scale: number): string {
  if (/[^0-9]/.test(digits)) throw new RangeError(`invalid decimal digits ${digits}`)
  const whole = digits.slice(0, digits.length - scale).replace(/^0+(?=\d)/, '') || '0'
  const text = scale > 0 ? `${whole}.${digits.slice(digits.length - scale)}` : whole
  return negative && /[1-9]/.test(digits) ? `-${text}` : text
}

/**
 * Encode a value as packed decimal of the given precision and scale.
 * Extra fraction digits are truncated, as Db2 does on assignment; too many
 * integer digits is a RangeError.
 */
export function encodePacked(value: unknown, precision: number, scale: number): Buffer {
  const { negative, whole, fraction } = parseDecimal(value)
  const frac = fraction.padEnd(scale, '0').slice(0, scale)
  const intDigits = whole.replace(/^0+/, '')
  if (intDigits.length > precision - scale) {
    throw new RangeError(`${String(value)} does not fit DECIMAL(${precision}, ${scale})`)
  }
  const n = packedLength(precision)
  const digits = (intDigits + frac).padStart(n * 2 - 1, '0')
  const out = Buffer.alloc(n)
  for (let i = 0; i < n; i++) {
    const hi = Number(digits[i * 2])
    const lo =
      i === n - 1 ? (negative && /[1-9]/.test(digits) ? 0x0d : 0x0c) : Number(digits[i * 2 + 1])
    out[i] = (hi << 4) | lo
  }
  return out
}

export interface ParsedDecimal {
  negative: boolean
  /** Integer digits, possibly with leading zeros. */
  whole: string
  /** Fraction digits. */
  fraction: string
}

const DECIMAL_TEXT = /^\s*([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?\s*$/

/** Parse a number, bigint or numeric string into decimal digits, exactly. */
export function parseDecimal(value: unknown): ParsedDecimal {
  let text: string
  if (typeof value === 'bigint') text = value.toString()
  else if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError(`${value} cannot be a DECIMAL`)
    text = String(value)
  } else if (typeof value === 'string') text = value
  else throw new TypeError(`${describe(value)} is not a decimal number`)
  const m = DECIMAL_TEXT.exec(text)
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) {
    throw new TypeError(`${describe(value)} is not a decimal number`)
  }
  let whole = m[2]!
  let fraction = m[3] ?? ''
  const exp = Number(m[4] ?? 0)
  if (exp > 0) {
    const moved = fraction.padEnd(exp, '0')
    whole += moved.slice(0, exp)
    fraction = moved.slice(exp)
  } else if (exp < 0) {
    const padded = whole.padStart(-exp, '0')
    fraction = padded.slice(padded.length + exp) + fraction
    whole = padded.slice(0, padded.length + exp)
  }
  return { negative: m[1] === '-', whole: whole || '0', fraction }
}
