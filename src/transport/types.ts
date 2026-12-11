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
   * The next whole DSS frame from the server, continuation segments included.
   * Frames already received are returned before a close or error is reported.
   * Rejects with Db2ConnectionError when the connection closes or fails, and
   * with Db2ProtocolError when the server sends bytes that are not a DSS.
   */
  readFrame(): Promise<Buffer>
  /** End the connection politely. Pending reads reject. Safe to call twice. */
  close(): Promise<void>
  /** Drop the connection now, failing pending reads with `error` if given. */
  destroy(error?: Error): void
  /** True once the connection is closed, destroyed or has failed. */
  readonly closed: boolean
}
