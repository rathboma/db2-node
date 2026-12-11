import { Db2ConnectionError } from '../errors'
import { collectReplies } from '../protocol/dss'
import type { ReplyCollector } from '../protocol/dss'

export interface CancellableRead {
  /** Read the next frame; rejects once `giveUp` aborts. */
  readFrame: (giveUp: AbortSignal) => Promise<Buffer>
  /** Correlation ids of the request chain's commands that expect replies. */
  expected: readonly number[]
  /** Aborting it cancels the request. */
  signal: AbortSignal
  /** Ask the server to interrupt the request; undefined when it cannot. */
  interrupt: ((signal: AbortSignal) => Promise<void>) | undefined
  /** How long (ms) the interrupt may take, and then the replies after it. */
  grace: number
  /**
   * Called when the replies came but the interrupt failed: the server may
   * still act on it, so the session must not send another request.
   */
  unsafe: (error: Error) => void
}

/**
 * Collect a request chain's replies. When `signal` aborts after the request
 * was sent, ask the server to interrupt it and keep reading: the replies
 * still come (with the interrupted statement's error, SQLCODE -952), so the
 * conversation stays in step and the session usable. Resolves only once the
 * interrupt is answered too, so it cannot hit the next request. The read is
 * abandoned, which fails the session, when the server cannot be
 * interrupted, the interrupt fails, or the interrupt or the replies after
 * it take longer than `grace` ms each.
 */
export async function readCancellable(r: CancellableRead): Promise<ReplyCollector> {
  const giveUp = new AbortController()
  let interrupting: Promise<Error | undefined> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stopAfter = (ms: number, message: string) => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      giveUp.abort(new Db2ConnectionError('CLOSED', message, { cause: r.signal.reason }))
    }, ms)
  }
  const onAbort = () => {
    if (!r.interrupt) {
      giveUp.abort(r.signal.reason)
      return
    }
    stopAfter(r.grace, `the server did not confirm the interrupt within ${r.grace} ms`)
    interrupting = r.interrupt(AbortSignal.timeout(r.grace)).then(
      () => {
        if (!giveUp.signal.aborted) {
          stopAfter(r.grace, `the server did not stop the request within ${r.grace} ms`)
        }
        return undefined
      },
      (cause: unknown) => {
        const error = new Db2ConnectionError('CLOSED', 'interrupting the request failed', { cause })
        giveUp.abort(error)
        return error
      },
    )
  }
  if (r.signal.aborted) onAbort()
  else r.signal.addEventListener('abort', onAbort, { once: true })
  try {
    let collector: ReplyCollector
    try {
      collector = await collectReplies(() => r.readFrame(giveUp.signal), r.expected)
    } finally {
      // A cancel after the replies are in has nothing left to stop.
      r.signal.removeEventListener('abort', onAbort)
    }
    const failed = await interrupting
    if (failed) r.unsafe(failed)
    return collector
  } finally {
    clearTimeout(timer)
  }
}
