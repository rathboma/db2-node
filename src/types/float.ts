import { describe } from './integer'

// REAL (4-byte) and DOUBLE (8-byte) IEEE 754 binary floating point, in the
// server's byte order.

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

/**
 * REAL as the shortest decimal that reads back as the same 32-bit float, so
 * a stored 1.1 comes back as 1.1 rather than 1.100000023841858.
 */
export function decodeReal(b: Uint8Array, at: number, littleEndian: boolean): number {
  const v = view(b).getFloat32(at, littleEndian)
  if (!Number.isFinite(v) || v === 0) return v
  for (let digits = 1; digits < 9; digits++) {
    const shorter = Number(v.toPrecision(digits))
    if (Math.fround(shorter) === v) return shorter
  }
  return v
}

export function decodeDouble(b: Uint8Array, at: number, littleEndian: boolean): number {
  return view(b).getFloat64(at, littleEndian)
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
    return Number(value)
  }
  throw new TypeError(`${describe(value)} is not a number`)
}

export function encodeFloat(value: unknown, size: 4 | 8, littleEndian: boolean): Buffer {
  const v = toNumber(value)
  const out = Buffer.alloc(size)
  if (size === 4) {
    if (Number.isFinite(v) && !Number.isFinite(Math.fround(v))) {
      throw new RangeError(`${v} is out of range for REAL`)
    }
    view(out).setFloat32(0, v, littleEndian)
  } else {
    view(out).setFloat64(0, v, littleEndian)
  }
  return out
}
