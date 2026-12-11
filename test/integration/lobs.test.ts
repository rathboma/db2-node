import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect, typed } from '../../src'
import type { Connection, LobStream } from '../../src'
import { sessionOf } from '../../src/client/connection'
import { describeWithProfile, getDb2Server, suiteSchemaName } from './harness/server'

// LOB streaming and chunked reads (#49): values past the 12 KiB inline and
// 1 MiB EXTDTA limits are read by progressive reference (GETNXTCHK), and
// LOB parameters can be streams.

async function open(): Promise<Connection> {
  const s = getDb2Server('default')
  return connect({ ...s, trace: false })
}

const MiB = 1024 * 1024

/** `size` bytes of a repeating pattern, `chunk` bytes at a time, never all in memory. */
async function* pattern(size: number, chunk = 256 * 1024): AsyncGenerator<Buffer> {
  for (let at = 0; at < size; at += chunk) {
    const n = Math.min(chunk, size - at)
    const b = Buffer.allocUnsafe(n)
    for (let i = 0; i < n; i++) b[i] = (at + i) % 251
    yield b
  }
}

async function digest(source: AsyncIterable<Buffer | string>): Promise<[string, number]> {
  const hash = createHash('sha256')
  let n = 0
  for await (const chunk of source) {
    const b = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
    hash.update(b)
    n += b.length
  }
  return [hash.digest('hex'), n]
}

/** Text with 1-, 2-, 3- and 4-byte UTF-8 characters, `chars` UTF-16 units or one less (never half a pair). */
const mixedText = (chars: number) =>
  'aé☃😀'
    .repeat(Math.ceil(chars / 5))
    .slice(0, chars)
    .replace(/[\ud800-\udbff]$/, '')

/** Index of the first character that differs, -1 when equal: keeps failures readable. */
function firstDifference(a: string, b: string): number {
  if (a === b) return -1
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return i
  return Math.min(a.length, b.length)
}

describeWithProfile('default')('LOBs', () => {
  let conn: Connection
  let schema: string
  const t = () => `${schema}.LOBS`

  beforeAll(async () => {
    conn = await open()
    schema = suiteSchemaName('lobs')
    await conn.execute(`CREATE SCHEMA ${schema}`)
    await conn.execute(
      `CREATE TABLE ${t()} (ID INTEGER NOT NULL PRIMARY KEY, B BLOB(200M), C CLOB(200M),
        D DBCLOB(50M), X XML, NB BLOB(10M) NOT NULL WITH DEFAULT)`,
    )
  })

  afterAll(async () => {
    if (!conn) return
    await conn.execute(`DROP TABLE ${t()}`).catch(() => {})
    await conn.execute(`DROP SCHEMA ${schema} RESTRICT`).catch(() => {})
    await conn.close()
  })

  describe('read whole (default)', () => {
    const sizes = [0, 5, 12 * 1024 + 1, 40_000, 3 * MiB + 17]
    beforeAll(async () => {
      for (const [i, n] of sizes.entries()) {
        const text = mixedText(n)
        await conn.execute(`INSERT INTO ${t()} (ID, B, C, D, X, NB) VALUES (?, ?, ?, ?, ?, ?)`, [
          i,
          Buffer.alloc(n, i + 1),
          text,
          text,
          `<doc>${'<r>x</r>'.repeat(Math.ceil(n / 8))}</doc>`,
          Buffer.alloc(n, 7),
        ])
      }
    })

    it('reads inline, EXTDTA and chunked values in one query, with nulls', async () => {
      await conn.execute(`INSERT INTO ${t()} (ID) VALUES (99)`)
      const { rows } = await conn.query(`SELECT * FROM ${t()} WHERE ID < 100 ORDER BY ID`)
      expect(rows).toHaveLength(sizes.length + 1)
      for (const [i, n] of sizes.entries()) {
        const row = rows[i]!
        expect(row.B).toEqual(Buffer.alloc(n, i + 1))
        expect(row.NB).toEqual(Buffer.alloc(n, 7))
        expect(firstDifference(row.C as string, mixedText(n))).toBe(-1)
        expect(firstDifference(row.D as string, mixedText(n))).toBe(-1)
        if (n > 24) expect(row.X).toContain(`${'<r>x</r>'.repeat(3)}`)
      }
      expect(rows.at(-1)).toMatchObject({ ID: 99, B: null, C: null, D: null, X: null })
      await conn.execute(`DELETE FROM ${t()} WHERE ID = 99`)
    })

    it('packs LOB rows into query blocks instead of one row per fetch', async () => {
      const sent: number[] = []
      const session = sessionOf(conn)
      const request = session.request.bind(session)
      session.request = (entries, options) => (sent.push(entries.length), request(entries, options))
      try {
        const { rows } = await conn.query(`SELECT ID, C FROM ${t()} WHERE ID < 4 ORDER BY ID`)
        expect(rows).toHaveLength(4)
      } finally {
        session.request = request
      }
      // Open (with the rows), then one fetch that ends the query, then the commit.
      expect(sent.length).toBeLessThanOrEqual(3)
    })
  })

  describe('streams', () => {
    it('inserts a 50 MB BLOB from a stream and reads it back as a stream', async () => {
      const size = 50 * MiB + 3
      const [expected] = await digest(pattern(size))
      await conn.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [
        100,
        Readable.from(pattern(size)),
      ])
      const cursor = await conn.cursor(`SELECT B FROM ${t()} WHERE ID = 100`, [], {
        lobs: 'stream',
      })
      try {
        const row = await cursor.next()
        const lob = row!.B as LobStream
        expect(lob.length).toBe(size)
        const before = process.memoryUsage().arrayBuffers
        let peak = 0
        const hash = createHash('sha256')
        let n = 0
        for await (const chunk of lob) {
          hash.update(chunk as Buffer)
          n += (chunk as Buffer).length
          peak = Math.max(peak, process.memoryUsage().arrayBuffers - before)
        }
        expect(n).toBe(size)
        expect(hash.digest('hex')).toBe(expected)
        // Chunks of 1 MiB, a few in flight: nowhere near the value's size.
        expect(peak).toBeLessThan(24 * MiB)
        expect(await cursor.next()).toBeUndefined()
      } finally {
        await cursor.close()
      }
      // Read whole, it is still correct.
      const { rows } = await conn.query(`SELECT B FROM ${t()} WHERE ID = 100`)
      expect(
        createHash('sha256')
          .update(rows[0]!.B as Buffer)
          .digest('hex'),
      ).toBe(expected)
      await conn.execute(`DELETE FROM ${t()} WHERE ID = 100`)
    }, 120_000)

    it('streams character LOBs with characters cut across chunks', async () => {
      const text = mixedText(MiB + 123)
      async function* pieces() {
        // Cut inside surrogate pairs on purpose.
        for (let at = 0; at < text.length; at += 70_001) yield text.slice(at, at + 70_001)
      }
      await conn.execute(`INSERT INTO ${t()} (ID, C, D) VALUES (?, ?, ?)`, [
        101,
        typed('CLOB', pieces()),
        Readable.from(pieces()),
      ])
      for await (const row of conn.stream(`SELECT C, D FROM ${t()} WHERE ID = 101`, {
        lobs: 'stream',
      })) {
        let c = ''
        for await (const s of row.C as LobStream) c += s
        let d = ''
        for await (const s of row.D as LobStream) d += s
        expect(firstDifference(c, text)).toBe(-1)
        expect(firstDifference(d, text)).toBe(-1)
      }
      await conn.execute(`DELETE FROM ${t()} WHERE ID = 101`)
    })

    it('gives every LOB cell as a stream, small ones too, and null as null', async () => {
      await conn.execute(`INSERT INTO ${t()} (ID, B, C) VALUES (102, BLOB(X'CAFE'), NULL)`)
      const cursor = await conn.cursor(`SELECT B, C FROM ${t()} WHERE ID = 102`, [], {
        lobs: 'stream',
      })
      const row = (await cursor.next())!
      expect(row.C).toBeNull()
      const [, n] = await digest(row.B as LobStream)
      expect(n).toBe(2)
      await cursor.close()
      await conn.execute(`DELETE FROM ${t()} WHERE ID = 102`)
    })

    it('expires streams that were not read before the next block', async () => {
      for (let i = 0; i < 3; i++) {
        await conn.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [
          110 + i,
          Buffer.alloc(100_000, i),
        ])
      }
      const cursor = await conn.cursor(`SELECT ID, B FROM ${t()} WHERE ID >= 110 ORDER BY ID`, [], {
        lobs: 'stream',
        blockSize: 512,
        rowMode: 'array',
      })
      const first = await cursor.nextRows()
      const rest: unknown[][] = []
      for (;;) {
        const block = await cursor.nextRows()
        if (block.length === 0) break
        // Read as they come: these work.
        for (const r of block) expect((await digest(r[1] as LobStream))[1]).toBe(100_000)
        rest.push(...block)
      }
      expect(first.length + rest.length).toBe(3)
      // The first block's streams were never started: reading now fails.
      await expect(digest(first[0]![1] as LobStream)).rejects.toThrow(/can no longer be read/)
      await conn.execute(`DELETE FROM ${t()} WHERE ID >= 110`)
    })

    it('refuses streams where rows are read whole', async () => {
      await expect(conn.query(`SELECT B FROM ${t()}`, [], { lobs: 'stream' })).rejects.toThrow(
        /cursor\(\) or stream\(\)/,
      )
    })

    it('refuses a stream for a parameter that is not a LOB', async () => {
      await expect(
        conn.execute(`INSERT INTO ${t()} (ID) VALUES (?)`, [Readable.from(['1'])]),
      ).rejects.toThrow(/only be sent to a LOB/)
    })

    it('a source that fails at once fails only the statement', async () => {
      const broken = new Readable({ read: () => broken.destroy(new Error('ENOENT: no file')) })
      await expect(
        conn.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [130, broken]),
      ).rejects.toThrow(/ENOENT/)
      expect((await conn.query('VALUES 1', [], { rowMode: 'array' })).rows).toEqual([[1]])
    })

    it('refuses a LOB stream of this connection as a parameter, and copies across', async () => {
      await conn.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [131, Buffer.alloc(MiB, 7)])
      const sql = `SELECT B FROM ${t()} WHERE ID = 131`
      const cursor = await conn.cursor(sql, [], { lobs: 'stream', rowMode: 'array' })
      const [[b]] = (await cursor.nextRows()) as [[LobStream]]
      await expect(
        conn.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [132, b]),
      ).rejects.toThrow(/same connection/)
      const other = await open()
      try {
        await other.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [132, b])
      } finally {
        await other.close()
      }
      await cursor.close()
      const { rows } = await conn.query(`SELECT LENGTH(B) AS N FROM ${t()} WHERE ID = 132`)
      expect(rows).toEqual([{ N: MiB }])
      await conn.execute(`DELETE FROM ${t()} WHERE ID IN (131, 132)`)
    })

    it('leaving a stream() loop early with unread LOB streams is safe', async () => {
      for (let i = 0; i < 3; i++) {
        await conn.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [140 + i, Buffer.alloc(MiB)])
      }
      const errors: unknown[] = []
      const onError = (e: unknown) => errors.push(e)
      process.on('uncaughtException', onError)
      try {
        const sql = `SELECT ID, B FROM ${t()} WHERE ID >= 140 ORDER BY ID`
        for await (const row of conn.stream(sql, [], { lobs: 'stream' })) {
          // Start reading the first stream, then leave with it and the others unread.
          ;(row.B as LobStream).once('data', () => {})
          break
        }
        await new Promise((r) => setTimeout(r, 50))
      } finally {
        process.off('uncaughtException', onError)
      }
      expect(errors).toEqual([])
      expect((await conn.query('VALUES 1', [], { rowMode: 'array' })).rows).toEqual([[1]])
      await conn.execute(`DELETE FROM ${t()} WHERE ID >= 140`)
    })

    it('a timeout stops a stalled source; the connection closes', async () => {
      const other = await open()
      const stalled = new Readable({ read() {} })
      stalled.push(Buffer.alloc(100_000))
      await expect(
        other.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [150, stalled], {
          timeout: 300,
        }),
      ).rejects.toThrow()
      await expect(other.query('VALUES 1')).rejects.toThrow()
      await other.close().catch(() => {})
      stalled.destroy()
    })

    it('inserts an empty stream as an empty value', async () => {
      await conn.execute(`INSERT INTO ${t()} (ID, B) VALUES (?, ?)`, [120, Readable.from([])])
      const { rows } = await conn.query(`SELECT LENGTH(B) AS N, B FROM ${t()} WHERE ID = 120`)
      expect(rows[0]).toEqual({ N: 0, B: Buffer.alloc(0) })
      await conn.execute(`DELETE FROM ${t()} WHERE ID = 120`)
    })
  })
})
