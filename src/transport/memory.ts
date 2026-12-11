import { Duplex } from 'node:stream'
import { Db2ProtocolError } from '../errors'
import { StreamTransport } from './stream-transport'
import type { StreamTransportOptions } from './stream-transport'

/**
 * The far end of an in-memory transport: what a server would be. Tests use
 * it to feed bytes to the driver and look at what the driver sent.
 */
export class MemoryPeer {
  /** Every `write()` the driver made, in order. */
  readonly writes: Buffer[] = []
  private readonly listeners: Array<(bytes: Buffer) => void> = []
  private ended = false

  /** @internal */
  constructor(private readonly duplex: Duplex) {}

  /** Bytes the driver sent, joined. */
  get sent(): Buffer {
    return Buffer.concat(this.writes)
  }

  /** Deliver bytes to the driver, as if the server sent them. */
  send(bytes: Uint8Array): void {
    if (!this.ended) this.duplex.push(Buffer.from(bytes))
  }

  /** Close the server side of the connection. */
  end(): void {
    if (this.ended) return
    this.ended = true
    this.duplex.push(null)
  }

  /** Fail the connection with a socket error. */
  fail(error: Error): void {
    this.duplex.destroy(error)
  }

  /** Call `listener` with each write the driver makes. */
  onWrite(listener: (bytes: Buffer) => void): void {
    this.listeners.push(listener)
  }

  /** @internal */
  received(bytes: Buffer): void {
    this.writes.push(bytes)
    for (const listener of this.listeners) listener(bytes)
  }
}

/** An in-memory transport and the peer that plays the server. */
export function createMemoryTransport(options: StreamTransportOptions = {}): {
  transport: StreamTransport
  peer: MemoryPeer
} {
  // eslint-disable-next-line prefer-const -- assigned after the duplex that uses it
  let peer: MemoryPeer
  const duplex = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      peer.received(Buffer.from(chunk))
      callback()
    },
    final(callback) {
      peer.end()
      callback()
    },
  })
  peer = new MemoryPeer(duplex)
  return { transport: new StreamTransport(duplex, options), peer }
}

/** One step of a recorded conversation. */
export interface ReplayStep {
  direction: 'send' | 'recv'
  bytes: Uint8Array
}

/**
 * A transport that replays a recorded conversation: it checks that the
 * driver sends the `send` steps byte for byte, and answers each with the
 * `recv` steps that follow it. A mismatch fails the transport with a
 * Db2ProtocolError that names the step and offset.
 */
export function createReplayTransport(
  steps: readonly ReplayStep[],
  options: StreamTransportOptions = {},
): { transport: StreamTransport; peer: MemoryPeer; done: () => boolean } {
  const { transport, peer } = createMemoryTransport(options)
  let next = 0
  let pending = Buffer.alloc(0)
  const answer = () => {
    while (steps[next]?.direction === 'recv') peer.send(steps[next++]!.bytes)
  }
  peer.onWrite((bytes) => {
    pending = Buffer.concat([pending, bytes])
    for (;;) {
      const step = steps[next]
      if (!step) {
        if (pending.length > 0)
          peer.fail(new Db2ProtocolError('replay: write after the end of the script'))
        return
      }
      if (pending.length < step.bytes.length) return
      const at = firstDifference(pending, step.bytes)
      if (at !== undefined) {
        peer.fail(
          new Db2ProtocolError(`replay: sent bytes differ from step ${next}`, { offset: at }),
        )
        return
      }
      pending = pending.subarray(step.bytes.length)
      next++
      answer()
      if (pending.length === 0) return
    }
  })
  answer()
  return { transport, peer, done: () => next >= steps.length && pending.length === 0 }
}

function firstDifference(actual: Uint8Array, expected: Uint8Array): number | undefined {
  for (let i = 0; i < expected.length; i++) if (actual[i] !== expected[i]) return i
  return undefined
}
