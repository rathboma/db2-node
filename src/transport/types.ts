/**
 * A connection that carries whole DSS frames. The session layer talks to this
 * interface only, so its tests can run on an in-memory transport.
 */
export interface Transport extends AsyncIterable<Buffer> {
  /**
   * Send bytes that hold one or more whole DSS frames (a request chain).
   * Resolves once the bytes are handed to the socket. Rejects with
   * Db2ConnectionError when the connection is closed or has failed, and with
   * Db2ProtocolError if the bytes are not whole frames.
   */
  write(frames: Uint8Array): Promise<void>
  /**
   * Send one DSS as its segments are produced (a LOB parameter read from a
   * stream): each piece is written once the previous one is handed to the
   * socket. The pieces must add up to whole DSS frames; the trace notes the
   * DSS instead of dumping it. If the source fails part way, the stream
   * position is lost: destroy the transport.
   */
  writeStream(segments: AsyncIterable<Uint8Array>): Promise<void>
  /**
   * The next whole DSS frame from the server, continuation segments included.
   * Frames already received are returned before a close or error is reported.
   * Rejects with Db2ConnectionError when the connection closes or fails, and
   * with Db2ProtocolError when the server sends bytes that are not a DSS.
   * Aborting `signal` withdraws the read, so it cannot take a later frame,
   * and rejects with the signal's reason. A read abandoned mid reply chain
   * leaves the stream position unknown: destroy the transport after it.
   */
  readFrame(options?: ReadFrameOptions): Promise<Buffer>
  /**
   * End the connection politely. Pending reads reject and frames not yet
   * read are discarded. Safe to call twice.
   */
  close(): Promise<void>
  /** Drop the connection now, failing pending reads with `error` if given. */
  destroy(error?: Error): void
  /**
   * True once nothing more can be written: closed, destroyed or failed.
   * After the server closes, frames it sent before closing can still be read
   * (often the reply that explains the disconnect), so keep calling
   * `readFrame()` until it rejects rather than checking this first.
   */
  readonly closed: boolean
  /**
   * Call `listener` once, asynchronously, when the transport becomes closed
   * (by either side, or a failure), with the reason. Lets an idle session
   * notice that the server went away.
   */
  onClosed(listener: (reason: Error) => void): void
  /** Write a free-form line to the protocol trace, if tracing is on. */
  traceEvent?(message: string): void
}

export interface ReadFrameOptions {
  /** Abort the read, e.g. for a query timeout or cancel. */
  signal?: AbortSignal
}
