import { Db2CancelledError } from '../errors'
import { encodeStreamedDss, primeStreamedDss } from '../protocol/dss'
import type { StreamedDss } from '../protocol/dss'
import type { Transport } from '../transport'

/**
 * Read the first chunk of every streamed source before anything is sent,
 * so a source that fails at once leaves the session usable.
 */
export async function primeStreams(parts: readonly (Buffer | StreamedDss)[]) {
  const primed: (Buffer | StreamedDss)[] = []
  const releases: (() => Promise<unknown>)[] = []
  try {
    for (const part of parts) {
      if (Buffer.isBuffer(part)) primed.push(part)
      else {
        const { dss, release } = await primeStreamedDss(part)
        primed.push(dss)
        releases.push(release)
      }
    }
    return primed
  } catch (err) {
    zero(parts)
    await Promise.allSettled(releases.map((release) => release()))
    throw err
  }
}

/**
 * Segments of a streamed DSS, stopping as soon as either signal aborts
 * (cancel(), a timeout), even while the source is slow to give data.
 */
async function* abortable(
  segments: AsyncIterator<Buffer>,
  ...signals: (AbortSignal | undefined)[]
): AsyncGenerator<Buffer> {
  const live = signals.filter((s): s is AbortSignal => s !== undefined)
  const signal = AbortSignal.any(live)
  let stop = () => {}
  const aborted = new Promise<never>((_, reject) => {
    stop = () =>
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Db2CancelledError('the request was cancelled while a LOB was being sent'),
      )
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  aborted.catch(() => {})
  try {
    for (;;) {
      const next = await Promise.race([segments.next(), aborted])
      if (next.done) return
      yield next.value
    }
  } finally {
    signal.removeEventListener('abort', stop)
    void segments.return?.(undefined)?.catch(() => {})
  }
}

/** Requests can hold credentials (SECCHK): wipe what was sent. */
export function zero(parts: readonly unknown[]) {
  for (const part of parts) if (Buffer.isBuffer(part)) part.fill(0)
}

/** Write a request chain's parts in order; a streamed DSS stops if a signal aborts. */
export async function writeParts(
  transport: Transport,
  parts: readonly (Buffer | StreamedDss)[],
  ...signals: (AbortSignal | undefined)[]
): Promise<void> {
  for (const part of parts) {
    if (Buffer.isBuffer(part)) await transport.write(part)
    else await transport.writeStream(abortable(encodeStreamedDss(part), ...signals))
  }
}
