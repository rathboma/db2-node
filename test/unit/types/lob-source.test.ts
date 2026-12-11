import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { isLobSource, lobBytes } from '../../../src/types'

async function bytes(source: AsyncIterable<Uint8Array | string>): Promise<Buffer> {
  const out: Uint8Array[] = []
  for await (const b of lobBytes(source)) out.push(b)
  return Buffer.concat(out)
}

async function* of(...chunks: (Uint8Array | string)[]) {
  yield* chunks
}

describe('LOB sources', () => {
  it('knows a stream from bytes and strings', () => {
    expect(isLobSource(Readable.from([]))).toBe(true)
    expect(isLobSource(of())).toBe(true)
    expect(isLobSource(Buffer.alloc(1))).toBe(false)
    expect(isLobSource('text')).toBe(false)
    expect(isLobSource(null)).toBe(false)
    expect(isLobSource([1, 2])).toBe(false)
  })

  it('sends strings as UTF-8, joining a surrogate pair cut between chunks', async () => {
    const text = 'a😀b'
    expect(await bytes(of(text.slice(0, 2), text.slice(2)))).toEqual(Buffer.from(text))
    expect(await bytes(of('x', Buffer.of(1, 2), 'é'))).toEqual(
      Buffer.from([0x78, 1, 2, 0xc3, 0xa9]),
    )
    // A lone high surrogate at the very end stays lone: U+FFFD.
    expect(await bytes(of('a\ud83d'))).toEqual(Buffer.from('a�'))
  })

  it('refuses chunks that are not bytes or strings', async () => {
    await expect(bytes(of(42 as never))).rejects.toThrow(TypeError)
  })
})
