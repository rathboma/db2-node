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
  /** How long (ms) to wait for the interrupt and the replies before giving up. */
  grace: number
}

/**
 * Collect a request chain's replies. When `signal` aborts after the request
 * was sent, ask the server to interrupt it and keep reading: the replies
 * still come (with the interrupted statement's error, SQLCODE -952), so the
 * conversation stays in step and the session usable. Resolves only once the
 * interrupt is answered too, so a late interrupt cannot hit the next
 * request. The read is abandoned, which fails the session, when the server
 * cannot be interrupted, the interrupt fails, or nothing ends within
 * `grace` ms.
 */
export async function readCancellable(r: CancellableRead): Promise<ReplyCollector> {
  const giveUp = new AbortController()
  let interrupting: Promise<unknown> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const onAbort = () => {
    if (!r.interrupt) {
      giveUp.abort(r.signal.reason)
      return
    }
    interrupting = r.interrupt(AbortSignal.timeout(r.grace)).catch((cause: unknown) => {
      giveUp.abort(new Db2ConnectionError('CLOSED', 'interrupting the request failed', { cause }))
    })
    timer = setTimeout(() => {
      const message = `the server did not stop the request within ${r.grace} ms`
      giveUp.abort(new Db2ConnectionError('CLOSED', message, { cause: r.signal.reason }))
    }, r.grace)
  }
  if (r.signal.aborted) onAbort()
  else r.signal.addEventListener('abort', onAbort, { once: true })
  try {
    const collector = await collectReplies(() => r.readFrame(giveUp.signal), r.expected)
    await interrupting
    return collector
  } finally {
    r.signal.removeEventListener('abort', onAbort)
    clearTimeout(timer)
  }
}
