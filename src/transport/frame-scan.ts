import { Db2ProtocolError } from '../errors'

// DDM: Data Stream Structure (DSS) header, Open Group C116.
//
//   bytes 0-1  length of this segment, header included. The high bit set
//              means a continuation segment follows (DSS continuation).
//   byte  2    X'D0', the DDM magic byte
//   byte  3    format: chaining flags (high nibble) and DSS type (low nibble)
//   bytes 4-5  request correlation id
//
// A continued DSS is followed by continuation segments, each with a 2-byte
// header: the segment length including those 2 bytes, high bit set when
// another segment follows. This file is the only parser of these lengths:
// protocol/dss imports it instead of reading them a second time.

/** Length of the DSS header. */
export const DSS_HEADER_LENGTH = 6
/** Byte 2 of every DSS header. */
export const DSS_MAGIC = 0xd0
/** High bit of a segment length: another continuation segment follows. */
export const DSS_CONTINUES = 0x8000
/** Largest segment length a 15-bit length field can hold. */
export const DSS_MAX_SEGMENT = 0x7fff
/** Length of a continuation segment header. */
export const DSS_CONTINUATION_HEADER_LENGTH = 2

/**
 * Where a frame scan has got to, so a scan can resume when more bytes arrive
 * instead of starting over at the frame's first segment.
 */
export interface FrameScanState {
  /** Offset, from the frame start, of the next segment header to read. 0 before the DSS header. */
  next: number
  /** Whether the last header read says another continuation segment follows. */
  more: boolean
}

export function newFrameScanState(): FrameScanState {
  return { next: 0, more: false }
}

/**
 * Scan the DSS starting at `start`, using bytes up to `end`. Returns the
 * frame's wire length (all segments) once it is complete, or undefined if
 * more bytes are needed; `state` then says where to resume. Throws
 * Db2ProtocolError if the bytes are not a DSS.
 */
export function scanFrame(
  buf: Uint8Array,
  start: number,
  end: number,
  state: FrameScanState = newFrameScanState(),
  maxFrameBytes = Number.MAX_SAFE_INTEGER,
): number | undefined {
  const available = end - start
  if (state.next === 0) {
    if (available < DSS_HEADER_LENGTH) return undefined
    if (buf[start + 2] !== DSS_MAGIC) {
      throw new Db2ProtocolError(`expected DSS magic byte 0xd0, got 0x${hex2(buf[start + 2])}`, {
        offset: start + 2,
      })
    }
    const len = u16(buf, start)
    const seg = len & DSS_MAX_SEGMENT
    if (seg < DSS_HEADER_LENGTH) {
      throw new Db2ProtocolError(`DSS length ${seg} is shorter than its header`, { offset: start })
    }
    state.next = seg
    state.more = (len & DSS_CONTINUES) !== 0
  }
  while (state.more) {
    checkSize(state.next, maxFrameBytes, start)
    if (available < state.next + DSS_CONTINUATION_HEADER_LENGTH) return undefined
    const at = start + state.next
    const len = u16(buf, at)
    const seg = len & DSS_MAX_SEGMENT
    // DDM: SYNERRCD X'16', a continuation length must be greater than 2.
    if (seg <= DSS_CONTINUATION_HEADER_LENGTH) {
      throw new Db2ProtocolError(`DSS continuation length ${seg} must be more than 2`, {
        offset: at,
      })
    }
    state.next += seg
    state.more = (len & DSS_CONTINUES) !== 0
  }
  checkSize(state.next, maxFrameBytes, start)
  return available >= state.next ? state.next : undefined
}

function checkSize(length: number, max: number, start: number) {
  if (length > max) {
    throw new Db2ProtocolError(`DSS of more than ${max} bytes exceeds maxFrameBytes`, {
      offset: start,
    })
  }
}

function u16(buf: Uint8Array, pos: number): number {
  return (buf[pos]! << 8) | buf[pos + 1]!
}

function hex2(b: number | undefined): string {
  return (b ?? 0).toString(16).padStart(2, '0')
}
