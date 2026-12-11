import { Db2ProtocolError } from '../errors'
import { newFrameScanState, scanFrame } from './frame-scan'

/** Default upper bound on one DSS including its continuation segments: 256 MiB. */
export const DEFAULT_MAX_FRAME_BYTES = 256 * 1024 * 1024

const INITIAL_CAPACITY = 64 * 1024
/** Above this capacity, an emptied buffer is released rather than kept. */
const RETAIN_CAPACITY = 1024 * 1024

export interface FrameSplitterOptions {
  /** Largest DSS accepted, continuation segments included. */
  maxFrameBytes?: number
}

/**
 * Cuts a TCP byte stream into whole DSS frames (header plus any continuation
 * segments). Chunks may split a frame anywhere, including inside a header.
 * Bytes are copied into one growing buffer, and a scan resumes where it
 * stopped, so a large frame that arrives in many chunks costs linear time.
 *
 * Every frame is buffered whole, so a DSS (with all its continuation
 * segments) must fit in `maxFrameBytes`, and costs about three times its
 * size while it is cut and decoded. Large LOBs that arrive as one continued
 * DSS will need a streaming read path before LOB support lands.
 */
export class DssFrameSplitter {
  private buf: Buffer = Buffer.alloc(0)
  private start = 0
  private end = 0
  private state = newFrameScanState()
  private readonly maxFrameBytes: number

  constructor(options: FrameSplitterOptions = {}) {
    this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES
  }

  /** Bytes received that are not yet part of a complete frame. */
  get bufferedBytes(): number {
    return this.end - this.start
  }

  /**
   * Add bytes from the stream and return the frames they complete, in order.
   * Each returned frame is a fresh copy. Throws Db2ProtocolError on bytes
   * that are not a DSS; the splitter cannot be used after that.
   */
  push(chunk: Uint8Array): Buffer[] {
    this.append(chunk)
    const frames: Buffer[] = []
    for (;;) {
      const length = scanFrame(this.buf, this.start, this.end, this.state, this.maxFrameBytes)
      if (length === undefined) break
      frames.push(Buffer.from(this.buf.subarray(this.start, this.start + length)))
      this.start += length
      this.state = newFrameScanState()
    }
    if (this.start === this.end) this.reset()
    else if (this.buf.length > RETAIN_CAPACITY && this.bufferedBytes < RETAIN_CAPACITY / 4) {
      // A large frame just left: keep the small partial one in a small buffer.
      const next = Buffer.allocUnsafe(Math.max(INITIAL_CAPACITY, this.bufferedBytes * 2))
      this.buf.copy(next, 0, this.start, this.end)
      this.buf = next
      this.end -= this.start
      this.start = 0
    }
    return frames
  }

  /** Call at end of stream: throws if a frame was cut off part way. */
  finish(): void {
    if (this.bufferedBytes > 0) {
      throw new Db2ProtocolError(
        `stream ended inside a DSS (${this.bufferedBytes} bytes of an incomplete frame)`,
      )
    }
  }

  private append(chunk: Uint8Array) {
    const needed = this.end - this.start + chunk.length
    if (this.end + chunk.length > this.buf.length) {
      if (needed <= this.buf.length && this.start > 0) {
        this.buf.copyWithin(0, this.start, this.end)
      } else {
        const next = Buffer.allocUnsafe(Math.max(needed, this.buf.length * 2, INITIAL_CAPACITY))
        this.buf.copy(next, 0, this.start, this.end)
        this.buf = next
      }
      this.end -= this.start
      this.start = 0
    }
    this.buf.set(chunk, this.end)
    this.end += chunk.length
  }

  private reset() {
    this.start = 0
    this.end = 0
    if (this.buf.length > RETAIN_CAPACITY) this.buf = Buffer.alloc(0)
  }
}
