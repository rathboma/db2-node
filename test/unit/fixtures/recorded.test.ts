import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SECRET_PARAMS, walkDss } from '../../../src/trace'
import type { TraceObject } from '../../../src/trace'
import { FIXTURES_DIR, loadConversation } from '../../helpers/hex-fixtures'

// Sanity checks on fixtures written by `pnpm fixtures:record`, so a broken
// or unscrubbed recording cannot be committed unnoticed.

const RECORDED = path.join(FIXTURES_DIR, 'recorded')
const files = readdirSync(RECORDED).filter((f) => f.endsWith('.hex'))

const secretData = (objects: TraceObject[]): Uint8Array[] =>
  objects.flatMap((o) => [
    ...(SECRET_PARAMS.has(o.codePoint) ? [o.data] : []),
    ...secretData(o.children ?? []),
  ])

describe('recorded fixtures', () => {
  it('exist', () => {
    expect(files).toEqual(expect.arrayContaining(['connect.hex', 'simple-query.hex']))
  })

  describe.each(files)('%s', (file) => {
    const chunks = loadConversation(`recorded/${file}`)

    it('alternates send and recv, starting with send', () => {
      expect(chunks.length).toBeGreaterThan(1)
      chunks.forEach((c, i) => expect(c.direction).toBe(i % 2 === 0 ? 'send' : 'recv'))
    })

    it('holds only whole, well-formed DSS frames', () => {
      for (const chunk of chunks) {
        const frames = walkDss(chunk.bytes)
        expect(frames.filter((f) => f.error)).toEqual([])
        expect(frames.reduce((n, f) => n + f.length, 0)).toBe(chunk.bytes.length)
      }
    })

    it('has every password and security token masked', () => {
      for (const chunk of chunks) {
        const secrets = walkDss(chunk.bytes).flatMap((f) => secretData(f.objects))
        for (const data of secrets) expect([...data].every((b) => b === 0x2a)).toBe(true)
      }
    })
  })
})
