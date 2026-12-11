import net from 'node:net'
import type { HexChunk } from '../../helpers/hex-fixtures'

/**
 * A TCP proxy that records DRDA traffic for fixtures. Any client can be
 * pointed at it: IBM's CLP today, the driver's own transport later.
 *
 * Bytes are grouped into turns: everything one side sends until the other
 * side answers is one chunk. DRDA is request/reply, so a turn is a whole
 * request chain or a whole reply chain, which is what formatHexFixture and
 * its secret scrubbing need.
 */

export interface RecordingProxy {
  port: number
  /** Conversations finished or in progress since the last call, one per connection. */
  takeConversations(): HexChunk[][]
  close(): Promise<void>
}

export async function startRecordingProxy(options: {
  target: { host: string; port: number }
  listenPort?: number
  listenHost?: string
}): Promise<RecordingProxy> {
  let conversations: Conversation[] = []
  const sockets = new Set<net.Socket>()

  const server = net.createServer((client) => {
    const conversation = new Conversation()
    conversations.push(conversation)
    const upstream = net.connect(options.target)
    for (const s of [client, upstream]) {
      sockets.add(s)
      s.on('close', () => sockets.delete(s))
    }
    client.on('data', (data: Buffer) => {
      conversation.add('send', data)
      upstream.write(data)
    })
    upstream.on('data', (data: Buffer) => {
      conversation.add('recv', data)
      client.write(data)
    })
    client.on('end', () => upstream.end())
    upstream.on('end', () => client.end())
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.listenPort ?? 0, options.listenHost ?? '127.0.0.1', resolve)
  })

  return {
    port: (server.address() as net.AddressInfo).port,
    takeConversations() {
      const taken = conversations.map((c) => c.chunks()).filter((c) => c.length > 0)
      conversations = []
      return taken
    },
    close() {
      for (const s of sockets) s.destroy()
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

/** Turn-grouped bytes of one connection. */
export class Conversation {
  private readonly turns: { direction: 'send' | 'recv'; parts: Buffer[] }[] = []

  add(direction: 'send' | 'recv', data: Buffer): void {
    const last = this.turns.at(-1)
    if (last?.direction === direction) last.parts.push(Buffer.from(data))
    else this.turns.push({ direction, parts: [Buffer.from(data)] })
  }

  chunks(): HexChunk[] {
    return this.turns.map((t) => ({ direction: t.direction, bytes: Buffer.concat(t.parts) }))
  }
}
