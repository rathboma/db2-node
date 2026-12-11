import { describe } from './integer'

/** Bytes of a binary parameter: a Buffer, Uint8Array or ArrayBuffer. */
export function toBytes(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array)
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  throw new TypeError(`${describe(value)} is not binary data (Buffer or Uint8Array)`)
}

/** Text of a character parameter. Numbers, bigints and booleans are converted with String(). */
export function toText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value)
  }
  throw new TypeError(`${describe(value)} is not text`)
}
