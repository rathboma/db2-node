/**
 * A LOB parameter value read while the statement is sent: a Node
 * `Readable`, or any async iterable of bytes or strings. Strings are sent
 * as UTF-8.
 */
export type LobSource = AsyncIterable<Uint8Array | string>

/** True for a value to stream as a LOB: async iterable, and not bytes or a string. */
export function isLobSource(value: unknown): value is LobSource {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Uint8Array) &&
    typeof (value as Partial<LobSource>)[Symbol.asyncIterator] === 'function'
  )
}

/**
 * The bytes of a LOB source. String chunks become UTF-8; a surrogate pair
 * split across two chunks is joined first, so it is not sent as two U+FFFD.
 */
export async function* lobBytes(source: LobSource): AsyncGenerator<Uint8Array, void, undefined> {
  let carry = ''
  for await (const chunk of source) {
    if (typeof chunk === 'string') {
      let text = carry + chunk
      carry = ''
      const last = text.charCodeAt(text.length - 1)
      if (last >= 0xd800 && last <= 0xdbff) {
        carry = text.slice(-1)
        text = text.slice(0, -1)
      }
      if (text.length > 0) yield Buffer.from(text, 'utf8')
    } else if (chunk instanceof Uint8Array) {
      if (carry) yield Buffer.from(carry, 'utf8')
      carry = ''
      if (chunk.length > 0) yield chunk
    } else {
      throw new TypeError(`a LOB stream gave a ${typeof chunk}, not bytes or a string`)
    }
  }
  if (carry) yield Buffer.from(carry, 'utf8')
}
