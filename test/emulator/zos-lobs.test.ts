import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { typed } from '../../src'
import type { LobStream } from '../../src'
import { useEmulator } from './helpers'

// LOBs from Db2 for z/OS (emulated): inline, EXTDTA and progressive
// references (GETNXTCHK), EBCDIC and Unicode character LOBs, streams.

const KiB = 1024
const MiB = 1024 * KiB

/** Text with 1-, 2-, 3- and 4-byte UTF-8 characters, never half a surrogate pair. */
const mixedText = (chars: number) =>
  'aé☃😀'
    .repeat(Math.ceil(chars / 5))
    .slice(0, chars)
    .replace(/[\ud800-\udbff]$/, '')

/** Text CCSID 37 can hold. */
const ebcdicText = (chars: number) => 'Grüße $£¢ '.repeat(Math.ceil(chars / 10)).slice(0, chars)

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

describe('LOBs on Db2 for z/OS', () => {
  const z = useEmulator()
  // Inline (<= 12 KiB), EXTDTA (<= 1 MiB) and by reference (> 1 MiB).
  const sizes = [0, 5, 12 * KiB + 1, 40_000, 3 * MiB + 17]

  it('reads BLOB and EBCDIC CLOB values of every size, with nulls', async () => {
    const conn = await z.connect()
    await conn.execute(
      'CREATE TABLE L (ID INT NOT NULL, B BLOB(10M), C CLOB(10M), NB BLOB(1M) NOT NULL)',
    )
    for (const [i, n] of sizes.entries()) {
      await conn.execute('INSERT INTO L VALUES (?, ?, ?, ?)', [
        i,
        Buffer.alloc(n, i + 1),
        ebcdicText(n),
        Buffer.alloc(Math.min(n, 50_000), 7),
      ])
    }
    await conn.execute("INSERT INTO L (ID, NB) VALUES (99, BLOB(X''))")
    const { rows, columns } = await conn.query('SELECT * FROM L ORDER BY ID')
    expect(columns.map((c) => [c.typeName, c.length, c.ccsid])).toEqual([
      ['INTEGER', 4, 0],
      ['BLOB', 10 * MiB, 0],
      ['CLOB', 10 * MiB, 37],
      ['BLOB', MiB, 0],
    ])
    expect(rows).toHaveLength(sizes.length + 1)
    for (const [i, n] of sizes.entries()) {
      expect(rows[i]!.B).toEqual(Buffer.alloc(n, i + 1))
      expect(rows[i]!.C).toBe(ebcdicText(n))
      expect(rows[i]!.NB).toEqual(Buffer.alloc(Math.min(n, 50_000), 7))
    }
    expect(rows.at(-1)).toEqual({ ID: 99, B: null, C: null, NB: Buffer.alloc(0) })
  })

  it('reads Unicode CLOB and DBCLOB columns in an EBCDIC subsystem', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE U (ID INT, C CLOB(10M), D DBCLOB(5M)) CCSID UNICODE')
    for (const [i, n] of sizes.entries()) {
      await conn.execute('INSERT INTO U VALUES (?, ?, ?)', [i, mixedText(n), mixedText(n)])
    }
    const { rows, columns } = await conn.query('SELECT C, D FROM U ORDER BY ID')
    expect(columns.map((c) => [c.typeName, c.ccsid])).toEqual([
      ['CLOB', 1208],
      ['DBCLOB', 1200],
    ])
    for (const [i, n] of sizes.entries()) {
      expect(rows[i]!.C).toBe(mixedText(n))
      expect(rows[i]!.D).toBe(mixedText(n))
    }
  })

  it('streams LOBs in and out', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE S (ID INT, B BLOB(100M), C CLOB(10M)) CCSID UNICODE')
    const size = 5 * MiB + 3
    const data = Buffer.alloc(size)
    for (let i = 0; i < size; i++) data[i] = i % 251
    const text = mixedText(MiB + 123)
    async function* pieces() {
      for (let at = 0; at < text.length; at += 70_001) yield text.slice(at, at + 70_001)
    }
    await conn.execute('INSERT INTO S VALUES (?, ?, ?)', [
      1,
      Readable.from([data.subarray(0, MiB), data.subarray(MiB)]),
      typed('CLOB', pieces()),
    ])
    const cursor = await conn.cursor('SELECT B, C FROM S', [], { lobs: 'stream' })
    try {
      const row = (await cursor.next())!
      const b = row.B as LobStream
      expect(b.length).toBe(size)
      const chunks: Buffer[] = []
      for await (const chunk of b) chunks.push(chunk as Buffer)
      expect(sha(Buffer.concat(chunks))).toBe(sha(data))
      let c = ''
      for await (const s of row.C as LobStream) c += s
      expect(c).toBe(text)
      expect(await cursor.next()).toBeUndefined()
    } finally {
      await cursor.close()
    }
  })

  it('reads a value by reference when its row is split across query blocks', async () => {
    const conn = await z.connect()
    await conn.execute('CREATE TABLE H (V VARCHAR(600) NOT NULL, B BLOB(10M) NOT NULL)')
    await conn.execute('INSERT INTO H VALUES (?, ?)', ['v'.repeat(495), Buffer.alloc(2 * MiB, 3)])
    await conn.execute('INSERT INTO H VALUES (?, ?)', ['w', Buffer.alloc(MiB + 1, 4)])
    const { rows } = await conn.query('SELECT V, B FROM H ORDER BY V', [], { blockSize: 512 })
    expect(rows.map((r) => [r.V, (r.B as Buffer).length, (r.B as Buffer)[0]])).toEqual([
      ['v'.repeat(495), 2 * MiB, 3],
      ['w', MiB + 1, 4],
    ])
  })
})
