import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Conversation, startRecordingProxy } from '../../integration/recorder/recording-proxy'
import type { RecordingProxy } from '../../integration/recorder/recording-proxy'

describe('Conversation', () => {
  it('groups consecutive data in one direction into one turn', () => {
    const c = new Conversation()
    c.add('send', Buffer.from('a'))
    c.add('send', Buffer.from('b'))
    c.add('recv', Buffer.from('c'))
    c.add('send', Buffer.from('d'))
    expect(c.chunks().map((t) => [t.direction, t.bytes.toString()])).toEqual([
      ['send', 'ab'],
      ['recv', 'c'],
      ['send', 'd'],
    ])
  })
})

describe('startRecordingProxy', () => {
  let upstream: net.Server | undefined
  let proxy: RecordingProxy | undefined
  afterEach(async () => {
    await proxy?.close()
    await new Promise<void>((r) => (upstream ? upstream.close(() => r()) : r()))
  })

  it('forwards both ways and records each connection as a conversation', async () => {
    upstream = net.createServer((s) => s.on('data', (d) => s.write(`re:${d}`)))
    await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r))
    const { port } = upstream.address() as net.AddressInfo
    proxy = await startRecordingProxy({ target: { host: '127.0.0.1', port } })

    const exchange = async (message: string) => {
      const client = net.connect(proxy!.port, '127.0.0.1')
      client.write(message)
      const [answer] = (await new Promise((resolve) =>
        client.once('data', (d) => resolve([d])),
      )) as [Buffer]
      client.destroy()
      return answer.toString()
    }
    expect(await exchange('one')).toBe('re:one')
    expect(await exchange('two')).toBe('re:two')

    const conversations = await proxy.takeConversations()
    expect(conversations.map((c) => c.map((t) => `${t.direction}:${t.bytes}`))).toEqual([
      ['send:one', 'recv:re:one'],
      ['send:two', 'recv:re:two'],
    ])
    expect(await proxy.takeConversations()).toEqual([])
  })
})
