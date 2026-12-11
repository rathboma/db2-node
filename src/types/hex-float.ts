// IBM System/370 hexadecimal floating point (HFP), how Db2 for z/OS stores
// REAL and DOUBLE and how a server whose TYPDEFNAM is QTDSQL370 sends them
// (DRDA's 370 environment; IEEE environments are QTDSQLX86, QTDSQL400 and
// QTDSQLASC). Big-endian: a sign bit, a 7-bit base-16 exponent biased by 64,
// then the fraction, 24 bits (REAL) or 56 bits (DOUBLE), read as 0.ffff...:
// value = (-1)^sign * 0.fraction * 16^(exponent - 64). There is no NaN or
// infinity, and every value fits in a JS number (16^63 is about 7.2e75).

const SIGN = 0x80

/** Decode a 4-byte (REAL) or 8-byte (DOUBLE) HFP value at `at`. */
export function decodeHexFloat(b: Uint8Array, at: number, size: 4 | 8): number {
  const head = b[at]!
  let fraction = 0n
  for (let i = 1; i < size; i++) fraction = (fraction << 8n) | BigInt(b[at + i]!)
  const fractionBits = (size - 1) * 8
  const exponent = (head & 0x7f) - 64
  // Number(bigint) rounds the fraction to 53 bits once; scaling by a power
  // of two is exact over HFP's whole range, so the result is correctly rounded.
  const magnitude = Number(fraction) * 2 ** (exponent * 4 - fractionBits)
  return head & SIGN ? -magnitude : magnitude
}

/**
 * REAL as the shortest decimal that encodes to the same HFP bits, so a stored
 * 1.1 comes back as 1.1 (as `decodeReal` does for IEEE). This assumes the
 * server rounded to nearest when it made the value; if it truncated, the
 * search can miss and the exact (longer) value comes back, which is still
 * the stored number. Not yet checked against Db2 for z/OS.
 */
export function decodeHexReal(b: Uint8Array, at: number): number {
  const v = decodeHexFloat(b, at, 4)
  if (v === 0) return v
  const bits = readU32(b, at)
  for (let digits = 1; digits < 10; digits++) {
    const shorter = Number(v.toPrecision(digits))
    if (readU32(encodeHexFloat(shorter, 4), 0) === bits) return shorter
  }
  return v
}

/**
 * Encode a number as HFP, rounding the fraction to nearest. Throws
 * RangeError for NaN, infinities and magnitudes HFP cannot hold; values too
 * small for it become zero, as on z/OS.
 */
export function encodeHexFloat(value: number, size: 4 | 8): Buffer {
  if (!Number.isFinite(value)) throw new RangeError(`${value} has no hexadecimal float form`)
  const out = Buffer.alloc(size)
  if (value === 0) {
    if (Object.is(value, -0)) out[0] = SIGN
    return out
  }
  const fractionBits = BigInt((size - 1) * 8)
  let exponent = Math.floor(Math.log2(Math.abs(value)) / 4) + 1
  // log2 can be off by one at exact powers of 16; fix the exponent so
  // that 1/16 <= |value| / 16^exponent < 1.
  if (Math.abs(value) >= 16 ** exponent) exponent++
  if (Math.abs(value) < 16 ** (exponent - 1)) exponent--
  let fraction = scaledFraction(Math.abs(value), exponent, fractionBits)
  if (fraction >> fractionBits) {
    // Rounding carried into a new hex digit.
    exponent++
    fraction >>= 4n
  }
  if (exponent + 64 > 127) throw new RangeError(`${value} is out of range for a hexadecimal float`)
  if (exponent + 64 < 0) return encodeHexFloat(value < 0 ? -0 : 0, size)
  out[0] = (value < 0 ? SIGN : 0) | (exponent + 64)
  for (let i = size - 1; i >= 1; i--) {
    out[i] = Number(fraction & 0xffn)
    fraction >>= 8n
  }
  return out
}

/** round(|value| / 16^exponent * 2^fractionBits), computed exactly. */
function scaledFraction(magnitude: number, exponent: number, fractionBits: bigint): bigint {
  // magnitude = mantissa * 2^e exactly, with an integer mantissa.
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, magnitude)
  const raw = view.getBigUint64(0)
  const biased = Number((raw >> 52n) & 0x7ffn)
  const mantissa = biased === 0 ? raw & 0xfffffffffffffn : (raw & 0xfffffffffffffn) | (1n << 52n)
  const e = (biased === 0 ? 1 : biased) - 1075
  const shift = BigInt(e - exponent * 4) + fractionBits
  if (shift >= 0n) return mantissa << shift
  const down = -shift
  const kept = mantissa >> down
  const rest = mantissa - (kept << down)
  const half = 1n << (down - 1n)
  return rest > half || (rest === half && (kept & 1n) === 1n) ? kept + 1n : kept
}

function readU32(b: Uint8Array, at: number): number {
  return ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0
}
