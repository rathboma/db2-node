import { encodeDss } from './encode'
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
}

export interface RequestChain {
  /** All DSSs of the chain, ready for one `Transport.write()`. */
  bytes: Buffer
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
  const parts = entries.map((entry, i) => {
    const next = entries[i + 1]
    const chained = next !== undefined
    if (entry.continueOnError && !chained) {
      throw new RangeError('continueOnError needs a DSS after it in the chain')
    }
    return encodeDss(
      {
        type: entry.type,
        correlationId: correlationIds[i]!,
        chained,
        continueOnError: entry.continueOnError ?? false,
        sameCorrelator: next?.sameCorrelator ?? false,
      },
      entry.payload,
    )
  })
  const expectedReplies: number[] = []
  entries.forEach((entry, i) => {
    const id = correlationIds[i]!
    if (entry.type === DssType.REQUEST && !expectedReplies.includes(id)) expectedReplies.push(id)
  })
  const bytes = Buffer.concat(parts)
  // The parts are copies; zero them, as a request may hold credentials.
  for (const part of parts) part.fill(0)
  return { bytes, correlationIds, expectedReplies }
}
