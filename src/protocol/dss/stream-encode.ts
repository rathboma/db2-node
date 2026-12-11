import {
  DSS_CONTINUATION_HEADER_LENGTH,
  DSS_CONTINUES,
  DSS_HEADER_LENGTH,
  DSS_MAX_SEGMENT,
} from '../../transport'
import { formatByte, writeHeader } from './encode'
import type { DssFields } from './encode'

/** A DSS whose payload ends with bytes read from `source` while it is sent. */
export interface StreamedDss {
  fields: DssFields
  /** Payload bytes before the source's, such as a DDM header of length X'8004'. */
  prefix: Uint8Array
  source: AsyncIterable<Uint8Array>
}

/**
 * Encode a DSS whose length is not known in advance, one segment at a time
 * (DDM: DSS continuation), as its payload is read: a segment is only
 * written once the next byte is known to exist, so the last one can clear
 * the continuation bit. Each yielded buffer is one segment, header
 * included; together they are one whole DSS. A payload that fits in one
 * segment comes out exactly as `encodeDss()` would write it.
 */
export async function* encodeStreamedDss({
  fields,
  prefix,
  source,
}: StreamedDss): AsyncGenerator<Buffer, void, undefined> {
  const format = formatByte(fields)
  let header = DSS_HEADER_LENGTH
  let segment = Buffer.allocUnsafe(DSS_MAX_SEGMENT)
  let fill = header
  const finish = (more: boolean): Buffer => {
    const out = segment.subarray(0, fill)
    if (header === DSS_HEADER_LENGTH) {
      writeHeader(out, more ? DSS_CONTINUES | DSS_MAX_SEGMENT : fill, format, fields.correlationId)
    } else {
      out.writeUInt16BE((more ? DSS_CONTINUES : 0) | fill, 0)
    }
    header = DSS_CONTINUATION_HEADER_LENGTH
    segment = Buffer.allocUnsafe(DSS_MAX_SEGMENT)
    fill = header
    return out
  }
  for await (const chunk of withPrefix(prefix, source)) {
    let at = 0
    while (at < chunk.length) {
      if (fill === DSS_MAX_SEGMENT) yield finish(true)
      const n = Math.min(DSS_MAX_SEGMENT - fill, chunk.length - at)
      segment.set(chunk.subarray(at, at + n), fill)
      fill += n
      at += n
    }
  }
  yield finish(false)
}

async function* withPrefix(
  prefix: Uint8Array,
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<Uint8Array> {
  yield prefix
  yield* source
}
