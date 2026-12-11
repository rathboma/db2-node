import { Db2ProtocolError } from '../../errors'
import {
  DSS_CONTINUATION_HEADER_LENGTH,
  DSS_HEADER_LENGTH,
  DSS_MAX_SEGMENT,
  scanFrame,
} from '../../transport'
import { DssFlag, isDssType } from './types'
import type { Dss } from './types'

/**
 * Decode the DSS at `offset`, joining continuation segments into one payload.
 * Throws Db2ProtocolError if the bytes there are not one whole DSS.
 */
export function decodeDss(buf: Uint8Array, offset = 0): Dss {
  const wireLength = scanFrame(buf, offset, buf.length)
  if (wireLength === undefined) {
    throw new Db2ProtocolError('incomplete DSS', { offset })
  }
  const format = buf[offset + 3]!
  // The high bit of the format byte is reserved; seeing it set means the
  // stream is out of step.
  if (format & 0x80)
    throw new Db2ProtocolError('reserved DSS format bit is set', { offset: offset + 3 })
  const type = format & 0x0f
  if (!isDssType(type))
    throw new Db2ProtocolError(`unknown DSS type ${type}`, { offset: offset + 3 })
  const firstLength = ((buf[offset]! << 8) | buf[offset + 1]!) & DSS_MAX_SEGMENT
  const segmented = firstLength !== wireLength
  return {
    type,
    correlationId: (buf[offset + 4]! << 8) | buf[offset + 5]!,
    chained: (format & DssFlag.CHAINED) !== 0,
    continueOnError: (format & DssFlag.CONTINUE_ON_ERROR) !== 0,
    sameCorrelator: (format & DssFlag.SAME_CORRELATOR) !== 0,
    payload: segmented
      ? joinSegments(buf, offset, firstLength, wireLength)
      : buf.subarray(offset + DSS_HEADER_LENGTH, offset + wireLength),
    offset,
    wireLength,
    segmented,
  }
}

/** Decode every DSS in `buf`, which must hold whole frames only. */
export function decodeDssFrames(buf: Uint8Array): Dss[] {
  const out: Dss[] = []
  let pos = 0
  while (pos < buf.length) {
    const dss = decodeDss(buf, pos)
    out.push(dss)
    pos += dss.wireLength
  }
  return out
}

/** Payload of a continued DSS, without its continuation headers. scanFrame has checked the lengths. */
function joinSegments(buf: Uint8Array, offset: number, first: number, wireLength: number) {
  const parts: Uint8Array[] = [buf.subarray(offset + DSS_HEADER_LENGTH, offset + first)]
  let pos = offset + first
  const end = offset + wireLength
  while (pos < end) {
    const seg = ((buf[pos]! << 8) | buf[pos + 1]!) & DSS_MAX_SEGMENT
    parts.push(buf.subarray(pos + DSS_CONTINUATION_HEADER_LENGTH, pos + seg))
    pos += seg
  }
  return Buffer.concat(parts)
}
