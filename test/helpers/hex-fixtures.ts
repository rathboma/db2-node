import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SECRET_CONTAINERS,
  SECRET_PARAMS,
  findSecretCodePoint,
  formatDss,
  walkDss,
} from '../../src/trace'
import type { TraceObject } from '../../src/trace'

/**
 * Hex fixtures: annotated hex dumps of real wire traffic, stored in test/fixtures/.
 *
 *     # EXCSAT sent by the driver
 *     @send
 *     00 54 d0 41 00 01      # DSS header
 *     00 4e 10 41            # EXCSAT
 *     @recv
 *     ...
 *
 * `#` and `//` start comments. `@send` / `@recv` start a new chunk in that
 * direction. Hex may be spaced (`d0 41`) or packed (`d041`).
 */

export type Direction = 'send' | 'recv'

export interface HexChunk {
  direction?: Direction
  bytes: Buffer
}

export const FIXTURES_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures',
)

/** Parse fixture text into chunks, split at `@send` / `@recv` markers. */
export function parseHexFixture(text: string, source = '<inline>'): HexChunk[] {
  const chunks: { direction?: Direction; hex: string[] }[] = [{ hex: [] }]
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/(#|\/\/).*$/, '').trim()
    if (!line) return
    if (line.startsWith('@')) {
      const dir = line.slice(1).trim()
      if (dir !== 'send' && dir !== 'recv')
        throw new Error(`${source}:${i + 1}: unknown marker ${line}`)
      chunks.push({ direction: dir, hex: [] })
      return
    }
    for (const token of line.split(/\s+/)) {
      if (!/^([0-9a-fA-F]{2})+$/.test(token)) {
        throw new Error(`${source}:${i + 1}: bad hex "${token}"`)
      }
      chunks.at(-1)!.hex.push(token)
    }
  })
  return chunks
    .filter((c, i) => i > 0 || c.hex.length > 0)
    .map((c) => ({ direction: c.direction, bytes: Buffer.from(c.hex.join(''), 'hex') }))
}

/** Read and parse a fixture from test/fixtures/, e.g. `loadConversation('connect.hex')`. */
export function loadConversation(name: string): HexChunk[] {
  const file = path.join(FIXTURES_DIR, name)
  return parseHexFixture(readFileSync(file, 'utf8'), name)
}

/**
 * All bytes of a fixture, or only those in one direction:
 * `loadHexFixture('connect.hex', 'send')`.
 */
export function loadHexFixture(name: string, direction?: Direction): Buffer {
  const all = loadConversation(name)
  if (direction && all.some((c) => !c.direction)) {
    throw new Error(`${name}: hex before the first @send/@recv marker has no direction`)
  }
  const chunks = all.filter((c) => !direction || c.direction === direction)
  return Buffer.concat(chunks.map((c) => c.bytes))
}

/**
 * Write chunks as fixture text, annotated with code point names. Used by the
 * recorder. PASSWORD, NEWPASSWORD and SECTKN data is replaced with `*` bytes
 * of the same length, so recorded credentials never reach a committed file.
 */
export function formatHexFixture(chunks: HexChunk[], header?: string): string {
  const out: string[] = []
  if (header) out.push(...header.split('\n').map((l) => `# ${l}`), '')
  for (const chunk of chunks) {
    const bytes = scrubSecrets(chunk.bytes)
    if (chunk.direction) out.push(`@${chunk.direction}`)
    for (const line of formatDss(bytes)) out.push(`# ${line}`)
    for (let i = 0; i < bytes.length; i += 16) {
      out.push(hexLine(bytes.subarray(i, i + 16)))
    }
    out.push('')
  }
  return out.join('\n')
}

const hexLine = (b: Buffer) => b.toString('hex').replace(/(..)(?!$)/g, '$1 ')

/** Copy of `bytes` with secret parameter data overwritten. Throws if it cannot tell. */
export function scrubSecrets(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes)
  for (const frame of walkDss(copy)) {
    const unsure = frame.segmented || (frame.rest && findSecretCodePoint(frame.rest) !== undefined)
    if (unsure && hasSecret(frame.objects, frame.rest)) {
      throw new Error(
        `cannot scrub secrets from DSS at offset ${frame.offset}; record whole frames`,
      )
    }
    scrubObjects(copy, frame.objects)
  }
  return copy
}

function scrubObjects(buf: Buffer, objects: TraceObject[]): void {
  for (const obj of objects) {
    if (SECRET_PARAMS.has(obj.codePoint))
      buf.fill(0x2a, obj.dataOffset, obj.dataOffset + obj.data.length)
    else if (obj.children) scrubObjects(buf, obj.children)
    else if (SECRET_CONTAINERS.has(obj.codePoint) && obj.data.length > 0) {
      throw new Error(`cannot parse security object at offset ${obj.offset}`)
    }
  }
}

function hasSecret(objects: TraceObject[], rest?: Uint8Array): boolean {
  const walk = (list: TraceObject[]): boolean =>
    list.some(
      (o) =>
        SECRET_PARAMS.has(o.codePoint) ||
        SECRET_CONTAINERS.has(o.codePoint) ||
        walk(o.children ?? []),
    )
  return walk(objects) || (rest !== undefined && findSecretCodePoint(rest) !== undefined)
}
