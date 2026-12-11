import type { TypeOptions } from './options'

// Integers: SMALLINT (2 bytes), INTEGER (4), BIGINT (8), two's complement in
// the server's byte order (TYPDEFNAM QTDSQLX86 little-endian, QTDSQL370 big-endian).

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

export function decodeSmallint(b: Uint8Array, at: number, littleEndian: boolean): number {
  return view(b).getInt16(at, littleEndian)
}

export function decodeInteger(b: Uint8Array, at: number, littleEndian: boolean): number {
  return view(b).getInt32(at, littleEndian)
}

export function decodeBigint(
  b: Uint8Array,
  at: number,
  littleEndian: boolean,
  mode: TypeOptions['bigint'],
): string | bigint | number {
  const v = view(b).getBigInt64(at, littleEndian)
  if (mode === 'bigint') return v
  if (mode === 'number') return Number(v)
  return v.toString()
}

const LIMITS = {
  2: [-0x8000n, 0x7fffn],
  4: [-0x80000000n, 0x7fffffffn],
  8: [-0x8000000000000000n, 0x7fffffffffffffffn],
} as const

/** Integer value of a parameter, or a TypeError/RangeError naming the problem. */
export function toInteger(value: unknown, size: 2 | 4 | 8): bigint {
  let v: bigint
  if (typeof value === 'bigint') v = value
  else if (typeof value === 'number' && Number.isInteger(value)) v = BigInt(value)
  else if (typeof value === 'string' && /^\s*[-+]?\d+\s*$/.test(value)) v = BigInt(value.trim())
  else if (typeof value === 'boolean') v = value ? 1n : 0n
  else throw new TypeError(`${describe(value)} is not an integer`)
  const [min, max] = LIMITS[size]
  if (v < min || v > max) {
    throw new RangeError(`${v} is out of range for a ${size * 8}-bit integer`)
  }
  return v
}

const BOOLEAN_TEXT = new Map([
  ['true', true],
  ['t', true],
  ['y', true],
  ['yes', true],
  ['1', true],
  ['false', false],
  ['f', false],
  ['n', false],
  ['no', false],
  ['0', false],
])

/** BOOLEAN parameter: a boolean, 0 or 1, or a string such as 'true' or 'N'. */
export function toBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (value === 0 || value === 1 || value === 0n || value === 1n) return Boolean(value)
  const parsed =
    typeof value === 'string' ? BOOLEAN_TEXT.get(value.trim().toLowerCase()) : undefined
  if (parsed === undefined) throw new TypeError(`${describe(value)} is not a boolean`)
  return parsed
}

export function encodeInteger(value: unknown, size: 2 | 4 | 8, littleEndian: boolean): Buffer {
  const v = toInteger(value, size)
  const out = Buffer.alloc(size)
  if (size === 2) out.writeInt16LE(Number(v))
  else if (size === 4) out.writeInt32LE(Number(v))
  else out.writeBigInt64LE(v)
  if (!littleEndian) out.reverse()
  return out
}

export function describe(value: unknown): string {
  if (typeof value === 'string') return `string ${JSON.stringify(value.slice(0, 40))}`
  if (value === null) return 'null'
  if (typeof value === 'object') return value.constructor?.name ?? 'object'
  return `${typeof value} ${String(value)}`
}
