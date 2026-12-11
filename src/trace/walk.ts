/**
 * Tolerant DSS/DDM walker for trace output and test diffs.
 *
 * This is not the protocol parser (that lives in protocol/dss and protocol/ddm).
 * It never throws: anything it cannot make sense of is returned as raw bytes,
 * because a trace of a broken stream is exactly when the trace matters.
 */

export interface TraceObject {
  /** Offset of the LL field in the walked buffer. */
  offset: number
  /** Total length including the LL/CP header. */
  length: number
  codePoint: number
  data: Uint8Array
  dataOffset: number
  /** Nested parameters, when the data parses cleanly as LL CP objects. */
  children?: TraceObject[]
}

export interface TraceDss {
  offset: number
  /** Total bytes on the wire for this DSS, including continuation headers. */
  length: number
  type: number
  chained: boolean
  continueOnError: boolean
  sameCorrelator: boolean
  correlationId: number
  /** True if the object was split across continuation segments. */
  segmented: boolean
  objects: TraceObject[]
  /** Bytes that could not be parsed as objects (or encrypted payload). */
  rest?: Uint8Array
  /** True for an encrypted object DSS, whose payload is ciphertext. */
  encrypted: boolean
  error?: string
}

const DSS_HEADER = 6
const DSS_MAGIC = 0xd0
const CONTINUES = 0x8000
const MAX_DEPTH = 4
const ENCOBJDSS = 0x04

/** Walk a buffer holding zero or more complete or partial DSS frames. */
export function walkDss(buf: Uint8Array): TraceDss[] {
  const frames: TraceDss[] = []
  let pos = 0
  while (pos < buf.length) {
    const frame = walkOne(buf, pos)
    frames.push(frame)
    if (frame.length <= 0) break
    pos += frame.length
  }
  return frames
}

function walkOne(buf: Uint8Array, offset: number): TraceDss {
  const frame: TraceDss = {
    offset,
    length: buf.length - offset,
    type: 0,
    chained: false,
    continueOnError: false,
    sameCorrelator: false,
    correlationId: 0,
    segmented: false,
    encrypted: false,
    objects: [],
  }
  if (buf.length - offset < DSS_HEADER || buf[offset + 2] !== DSS_MAGIC) {
    frame.error = 'not a DSS header'
    frame.rest = buf.subarray(offset)
    return frame
  }
  const fmt = buf[offset + 3]!
  frame.chained = (fmt & 0x40) !== 0
  frame.continueOnError = (fmt & 0x20) !== 0
  frame.sameCorrelator = (fmt & 0x10) !== 0
  frame.type = fmt & 0x0f
  frame.correlationId = u16(buf, offset + 4)

  const { payload, wireLength, error } = gatherPayload(buf, offset)
  frame.length = wireLength
  frame.segmented = (u16(buf, offset) & CONTINUES) !== 0
  if (error) frame.error = error

  if (frame.type === ENCOBJDSS) {
    // DRDA: encrypted object DSS. The payload is ciphertext, not DDM objects.
    frame.encrypted = true
    frame.rest = payload
    return frame
  }
  const objects = walkObjects(payload, offset + DSS_HEADER, 0)
  if (objects) frame.objects = objects
  else {
    frame.rest = payload
    frame.error ??= 'payload is not DDM objects'
  }
  return frame
}

/** Join a DSS segment and its continuation segments (DDM: DSS continuation). */
function gatherPayload(buf: Uint8Array, offset: number) {
  let len = u16(buf, offset)
  let segLen = len & ~CONTINUES
  if (segLen < DSS_HEADER) {
    return {
      payload: buf.subarray(offset + DSS_HEADER),
      wireLength: buf.length - offset,
      error: 'bad DSS length',
    }
  }
  const parts: Uint8Array[] = [buf.subarray(offset + DSS_HEADER, offset + segLen)]
  let pos = offset + segLen
  let error: string | undefined
  if (pos > buf.length) error = 'truncated DSS'
  while ((len & CONTINUES) !== 0 && !error) {
    if (pos + 2 > buf.length) {
      error = 'truncated continuation'
      break
    }
    len = u16(buf, pos)
    segLen = len & ~CONTINUES
    if (segLen < 2) {
      error = 'bad continuation length'
      break
    }
    parts.push(buf.subarray(pos + 2, pos + segLen))
    pos += segLen
    if (pos > buf.length) error = 'truncated continuation'
  }
  const wireLength = Math.min(pos, buf.length) - offset
  return { payload: concat(parts), wireLength, error }
}

/** Parse `LL CP data` objects that exactly fill `data`, or return undefined. */
export function walkObjects(
  data: Uint8Array,
  base: number,
  depth: number,
): TraceObject[] | undefined {
  const objects: TraceObject[] = []
  let pos = 0
  while (pos < data.length) {
    const obj = readObject(data, pos, base)
    if (!obj) return undefined
    if (depth < MAX_DEPTH && obj.data.length >= 4) {
      const children = walkObjects(obj.data, obj.dataOffset, depth + 1)
      if (children) obj.children = children
    }
    objects.push(obj)
    pos += obj.length
  }
  return objects
}

function readObject(data: Uint8Array, pos: number, base: number): TraceObject | undefined {
  if (data.length - pos < 4) return undefined
  const ll = u16(data, pos)
  const codePoint = u16(data, pos + 2)
  let header = 4
  let dataLen: number
  if ((ll & 0x8000) !== 0) {
    // DDM: extended length. The low bits give the header size (4 + 4, 6 or 8
    // length bytes); X'8004' means the length is unknown and the data runs to
    // the end of the enclosing object (layer B streaming).
    const extra = (ll & 0x7fff) - 4
    if (extra === 0) {
      dataLen = data.length - pos - header
    } else {
      if (extra !== 4 && extra !== 6 && extra !== 8) return undefined
      if (data.length - pos < 4 + extra) return undefined
      header += extra
      dataLen = readUIntBE(data, pos + 4, extra)
    }
  } else {
    if (ll < 4) return undefined
    dataLen = ll - 4
  }
  const end = pos + header + dataLen
  if (end > data.length) return undefined
  return {
    offset: base + pos,
    length: header + dataLen,
    codePoint,
    data: data.subarray(pos + header, end),
    dataOffset: base + pos + header,
  }
}

function u16(buf: Uint8Array, pos: number): number {
  return ((buf[pos] ?? 0) << 8) | (buf[pos + 1] ?? 0)
}

function readUIntBE(buf: Uint8Array, pos: number, n: number): number {
  let v = 0
  for (let i = 0; i < n; i++) v = v * 256 + buf[pos + i]!
  return v
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}
