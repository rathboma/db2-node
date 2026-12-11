import { decodeDssFrames } from '../../src/protocol/dss'
import { readDdmObjects } from '../../src/protocol/ddm'
import { createMemoryTransport } from '../../src/transport'
import type { MemoryPeer, StreamTransport } from '../../src/transport'
import { loadConversation } from './hex-fixtures'

/** One round trip of a recorded conversation. */
export interface RoundTrip {
  /** Code points of the commands the driver should send. */
  commands: number[]
  /** Reply frames to answer with. */
  replies: Buffer[]
}

/**
 * Round trips of a recorded fixture. Sent bytes are compared by command code
 * point only, because requests hold random tokens and the host name.
 */
export function loadRoundTrips(name: string): RoundTrip[] {
  const trips: RoundTrip[] = []
  for (const chunk of loadConversation(name)) {
    if (chunk.direction === 'send') {
      trips.push({ commands: commandCodePoints(chunk.bytes), replies: [] })
    } else {
      trips.at(-1)!.replies.push(chunk.bytes)
    }
  }
  return trips
}

function commandCodePoints(bytes: Uint8Array): number[] {
  return decodeDssFrames(bytes)
    .filter((d) => d.type === 1)
    .map((d) => readDdmObjects(d.payload)[0]!.codePoint)
}

/**
 * An in-memory transport whose peer answers each request chain with the next
 * scripted round trip, and records what the driver sent. A request that does
 * not match the script fails the connection.
 */
export function scriptedServer(trips: readonly RoundTrip[]): {
  transport: StreamTransport
  peer: MemoryPeer
  sent: Buffer[]
  done: () => boolean
} {
  const { transport, peer } = createMemoryTransport({ trace: false })
  const sent: Buffer[] = []
  let next = 0
  peer.onWrite((bytes) => {
    sent.push(Buffer.from(bytes))
    const trip = trips[next++]
    const got = commandCodePoints(bytes)
    if (!trip || got.join() !== trip.commands.join()) {
      peer.fail(new Error(`scripted server: unexpected commands ${got.map((c) => c.toString(16))}`))
      return
    }
    for (const reply of trip.replies) peer.send(reply)
  })
  return { transport, peer, sent, done: () => next === trips.length }
}
