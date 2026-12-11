import { expect } from 'vitest'
import { bytesDiff } from './bytes-diff'

interface BytesMatchers<R> {
  /** Byte-for-byte equality with an annotated DSS/DDM diff on failure. */
  toEqualBytes(expected: Uint8Array): R
}

declare module 'vitest' {
  /* eslint-disable @typescript-eslint/no-empty-object-type, @typescript-eslint/no-unused-vars */
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > extends BytesMatchers<R> {}
  /* eslint-enable */
}

expect.extend({
  toEqualBytes(received: Uint8Array, expected: Uint8Array) {
    const diff = bytesDiff(received, expected)
    return {
      pass: diff === undefined,
      message: () => (diff === undefined ? 'expected buffers to differ, but they are equal' : diff),
    }
  },
})
