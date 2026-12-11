/**
 * Tiny DSS/DDM builders for tests in this foundation work, before the real
 * protocol writers exist. Not used by src/.
 */

export function ddm(codePoint: number, ...parts: Uint8Array[]): Buffer {
  const data = Buffer.concat(parts)
  const head = Buffer.alloc(4)
  head.writeUInt16BE(data.length + 4, 0)
  head.writeUInt16BE(codePoint, 2)
  return Buffer.concat([head, data])
}

export interface DssOptions {
  type?: number
  correlationId?: number
  chained?: boolean
  sameCorrelator?: boolean
}

export function dss(payload: Uint8Array, options: DssOptions = {}): Buffer {
  const head = Buffer.alloc(6)
  head.writeUInt16BE(payload.length + 6, 0)
  head[2] = 0xd0
  head[3] = (options.type ?? 1) | (options.chained ? 0x40 : 0) | (options.sameCorrelator ? 0x10 : 0)
  head.writeUInt16BE(options.correlationId ?? 1, 4)
  return Buffer.concat([head, payload])
}

export const hex = (s: string): Buffer => Buffer.from(s.replace(/\s+/g, ''), 'hex')
