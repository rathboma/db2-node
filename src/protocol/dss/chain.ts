import { encodeDss } from './encode'
import type { StreamedDss } from './stream-encode'
import { DssType } from './types'

const MAX_ID = 0xffff

/** One DSS to send in a request chain. */
export interface ChainEntry {
  type: DssType
  /** DDM objects for this DSS. */
  payload: Uint8Array
  /**
   * Reuse the previous entry's correlation id. Command data (SQLSTT, SQLDTA,
   * SQLATTR) goes in an OBJDSS with the same correlation id as its command.
   */
  sameCorrelator?: boolean
  /** Ask the server to run the rest of the chain if this request fails. */
  continueOnError?: boolean
  /**
   * More payload, read while the DSS is sent: a LOB value of unknown
   * length, after a `payload` that opens a DDM object of length X'8004'.
   */
  stream?: AsyncIterable<Uint8Array>
}

export interface RequestChain {
  /** All DSSs of the chain, ready for one `Transport.write()`; empty when an entry streams. */
  bytes: Buffer
  /** The chain in order: whole DSSs, and DSSs to encode as their stream is read. */
  parts: Array<Buffer | StreamedDss>
  /** Correlation id of each entry, in order. */
  correlationIds: number[]
  /** Correlation ids the server will reply to, in order, without repeats. */
  expectedReplies: number[]
}

/**
 * Encode several DSSs as one request chain (DDM: chained DSSs), so they go to
 * the server in one round trip. Correlation ids start at `firstCorrelationId`
 * and go up by one for each entry that does not set `sameCorrelator`,
 * wrapping from 65535 to 1. A session can pass the id after the last one used. Every
 * DSS but the last has the chained flag; a DSS whose successor shares its
 * correlation id has the same-correlator flag.
 */
export function buildRequestChain(
  entries: readonly ChainEntry[],
  firstCorrelationId = 1,
): RequestChain {
  if (entries.length === 0) throw new RangeError('a request chain needs at least one DSS')
  if (entries[0]!.sameCorrelator)
    throw new RangeError('the first DSS of a chain has no correlator to share')
  const correlationIds: number[] = []
  if (
    !Number.isInteger(firstCorrelationId) ||
    firstCorrelationId < 1 ||
    firstCorrelationId > MAX_ID
  ) {
    throw new RangeError(`first correlation id ${firstCorrelationId} is not 1-65535`)
  }
  let id = firstCorrelationId - 1
  for (const entry of entries) {
    // Ids are 2 bytes; after X'FFFF' they wrap to 1, so a long-lived session
    // can keep counting. 0 is never used.
    if (!entry.sameCorrelator) id = id >= MAX_ID ? 1 : id + 1
    correlationIds.push(id)
  }
  const parts = entries.map((entry, i): Buffer | StreamedDss => {
    const next = entries[i + 1]
    const chained = next !== undefined
    if (entry.continueOnError && !chained) {
      throw new RangeError('continueOnError needs a DSS after it in the chain')
    }
    const fields = {
      type: entry.type,
      correlationId: correlationIds[i]!,
      chained,
      continueOnError: entry.continueOnError ?? false,
      sameCorrelator: next?.sameCorrelator ?? false,
    }
    if (entry.stream) {
      encodeDss(fields, entry.payload) // checks the fields now, before anything is sent
      return { fields, prefix: entry.payload, source: entry.stream }
    }
    return encodeDss(fields, entry.payload)
  })
  const merged = mergeWhole(parts)
  const expectedReplies = replyIds(entries, correlationIds)
  const streams = merged.some((p) => !Buffer.isBuffer(p))
  return {
    bytes: streams ? Buffer.alloc(0) : ((merged[0] as Buffer | undefined) ?? Buffer.alloc(0)),
    parts: merged,
    correlationIds,
    expectedReplies,
  }
}

/** Correlation ids of the requests (not their data), in order, without repeats. */
function replyIds(entries: readonly ChainEntry[], correlationIds: readonly number[]): number[] {
  const ids: number[] = []
  entries.forEach((entry, i) => {
    const id = correlationIds[i]!
    if (entry.type === DssType.REQUEST && !ids.includes(id)) ids.push(id)
  })
  return ids
}

/** Join neighbouring whole DSSs into one buffer each, zeroing the copies. */
function mergeWhole(parts: Array<Buffer | StreamedDss>): Array<Buffer | StreamedDss> {
  const out: Array<Buffer | StreamedDss> = []
  let run: Buffer[] = []
  const flush = () => {
    if (run.length === 0) return
    out.push(Buffer.concat(run))
    // The parts are copies; zero them, as a request may hold credentials.
    for (const part of run) part.fill(0)
    run = []
  }
  for (const part of parts) {
    if (Buffer.isBuffer(part)) run.push(part)
    else {
      flush()
      out.push(part)
    }
  }
  flush()
  return out
}
