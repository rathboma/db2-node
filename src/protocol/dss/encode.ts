import {
  DSS_CONTINUATION_HEADER_LENGTH,
  DSS_CONTINUES,
  DSS_HEADER_LENGTH,
  DSS_MAGIC,
  DSS_MAX_SEGMENT,
} from '../../transport'
import { DssFlag, isDssType } from './types'
import type { DssType } from './types'

export interface DssFields {
  type: DssType
  correlationId: number
  chained?: boolean
  continueOnError?: boolean
  sameCorrelator?: boolean
}

/** Payload bytes in the first segment of a continued DSS. */
const FIRST_SEGMENT_DATA = DSS_MAX_SEGMENT - DSS_HEADER_LENGTH
/** Payload bytes in a full continuation segment. */
const CONTINUATION_DATA = DSS_MAX_SEGMENT - DSS_CONTINUATION_HEADER_LENGTH

/**
 * Encode one DSS. Payloads that do not fit in one 32767-byte segment are
 * split into continuation segments (DDM: DSS continuation): the first
 * segment's length is X'FFFF', each full continuation segment starts X'FFFF',
 * and the last one has its high bit clear.
 */
export function encodeDss(fields: DssFields, payload: Uint8Array): Buffer {
  const format = formatByte(fields)
  const total = DSS_HEADER_LENGTH + payload.length
  if (total <= DSS_MAX_SEGMENT) {
    const out = Buffer.allocUnsafe(total)
    writeHeader(out, total, format, fields.correlationId)
    out.set(payload, DSS_HEADER_LENGTH)
    return out
  }
  const rest = payload.length - FIRST_SEGMENT_DATA
  const segments = Math.ceil(rest / CONTINUATION_DATA)
  const out = Buffer.allocUnsafe(total + segments * DSS_CONTINUATION_HEADER_LENGTH)
  writeHeader(out, DSS_CONTINUES | DSS_MAX_SEGMENT, format, fields.correlationId)
  out.set(payload.subarray(0, FIRST_SEGMENT_DATA), DSS_HEADER_LENGTH)
  let src = FIRST_SEGMENT_DATA
  let dst = DSS_MAX_SEGMENT
  while (src < payload.length) {
    const n = Math.min(CONTINUATION_DATA, payload.length - src)
    const more = src + n < payload.length
    out.writeUInt16BE((more ? DSS_CONTINUES : 0) | (n + DSS_CONTINUATION_HEADER_LENGTH), dst)
    out.set(payload.subarray(src, src + n), dst + DSS_CONTINUATION_HEADER_LENGTH)
    src += n
    dst += n + DSS_CONTINUATION_HEADER_LENGTH
  }
  return out
}

/** The DSS format byte: type and chaining flags. Throws RangeError on bad fields. */
export function formatByte(f: DssFields): number {
  if (!isDssType(f.type)) throw new RangeError(`unknown DSS type ${f.type}`)
  if (!Number.isInteger(f.correlationId) || f.correlationId < 0 || f.correlationId > 0xffff) {
    throw new RangeError(`correlation id ${f.correlationId} is not 0-65535`)
  }
  // DDM: SYNERRCD X'18' and X'1A', these flags are only valid on a chained DSS.
  if (!f.chained && (f.sameCorrelator || f.continueOnError)) {
    throw new RangeError('sameCorrelator and continueOnError need chained')
  }
  let format = f.type as number
  if (f.chained) format |= DssFlag.CHAINED
  if (f.continueOnError) format |= DssFlag.CONTINUE_ON_ERROR
  if (f.sameCorrelator) format |= DssFlag.SAME_CORRELATOR
  return format
}

export function writeHeader(out: Buffer, length: number, format: number, correlationId: number) {
  out.writeUInt16BE(length, 0)
  out[2] = DSS_MAGIC
  out[3] = format
  out.writeUInt16BE(correlationId, 4)
}
