import { Db2ProtocolError } from '../../errors'
import { decodeDss } from './decode'
import { DssType } from './types'
import type { Dss } from './types'

/**
 * Collects the reply DSSs for one request chain and groups them by
 * correlation id. The server answers requests in order, may send several
 * DSSs per request (for example OPNQRYRM, QRYDSC and QRYDTA), and marks every
 * reply DSS but the last with the chained flag.
 *
 * If a request fails and the chain did not ask to continue on error, the
 * server stops there, so later requests may get no reply: see `missing`.
 */
export class ReplyCollector {
  private readonly byCorrelation = new Map<number, Dss[]>()
  private readonly order: Dss[] = []
  private readonly stray: Dss[] = []
  private last = -1
  private done = false

  constructor(private readonly expected: readonly number[]) {
    if (expected.length === 0)
      throw new RangeError('a reply chain needs at least one expected reply')
    for (const id of expected) this.byCorrelation.set(id, [])
  }

  /** True once the last DSS of the reply chain has arrived. */
  get complete(): boolean {
    return this.done
  }

  /** Correlation ids of the requests in the chain that expect a reply, in order. */
  get expectedReplies(): readonly number[] {
    return this.expected
  }

  /** Every reply DSS, in arrival order. */
  get all(): readonly Dss[] {
    return this.order
  }

  /** Reply DSSs for one request, in arrival order. */
  repliesFor(correlationId: number): readonly Dss[] {
    return this.byCorrelation.get(correlationId) ?? []
  }

  /**
   * Reply DSSs with correlation id 0: the server sends these when it cannot
   * tie an error to a request, e.g. MGRLVLRM for a manager level conflict.
   */
  get unattributed(): readonly Dss[] {
    return this.stray
  }

  /** Expected correlation ids that got no reply. Meaningful once complete. */
  get missing(): number[] {
    return this.expected.filter((id) => this.byCorrelation.get(id)!.length === 0)
  }

  /**
   * Add the next reply DSS. Returns true when it ends the reply chain.
   * Throws Db2ProtocolError for a DSS that cannot belong to this chain.
   */
  add(dss: Dss): boolean {
    if (this.done)
      throw new Db2ProtocolError('reply DSS after the end of the reply chain', {
        offset: dss.offset,
      })
    if (dss.type === DssType.REQUEST || dss.type === DssType.REQUEST_NO_REPLY) {
      throw new Db2ProtocolError(`server sent a request DSS (type ${dss.type}) as a reply`)
    }
    if (dss.correlationId === 0 && !this.byCorrelation.has(0)) {
      this.stray.push(dss)
      this.order.push(dss)
      this.done = !dss.chained
      return this.done
    }
    const list = this.byCorrelation.get(dss.correlationId)
    if (!list) {
      throw new Db2ProtocolError(
        `reply has correlation id ${dss.correlationId}, which was not requested`,
      )
    }
    const previous = this.order.at(-1)
    if (previous?.sameCorrelator && previous.correlationId !== dss.correlationId) {
      throw new Db2ProtocolError(
        `reply DSS said the next one shares correlation id ${previous.correlationId}, got ${dss.correlationId}`,
      )
    }
    const index = this.expected.indexOf(dss.correlationId)
    if (index < this.last) {
      throw new Db2ProtocolError(
        `reply for correlation id ${dss.correlationId} arrived out of order`,
      )
    }
    this.last = index
    list.push(dss)
    this.order.push(dss)
    this.done = !dss.chained
    return this.done
  }
}

/**
 * Read frames until the reply chain for `expected` is complete. `readFrame`
 * is normally `Transport.readFrame`, which returns whole DSS frames. If this
 * throws, the position in the stream is unknown: destroy the transport.
 */
export async function collectReplies(
  readFrame: () => Promise<Uint8Array>,
  expected: readonly number[],
): Promise<ReplyCollector> {
  const collector = new ReplyCollector(expected)
  while (!collector.add(decodeDss(await readFrame()))) {
    // keep reading
  }
  return collector
}
