import { pipeline } from 'node:stream/promises'
import { Writable } from 'node:stream'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { RowStream } from '../../../src/client/stream'
import type {
  Connection,
  Cursor,
  ObjectRow,
  QueryOptions,
  QueryResult,
  ResultRow,
} from '../../../src'

/** A cursor that hands out `blocks` one per nextRows() and records calls. */
function fakeCursor(blocks: unknown[][], failAt?: number) {
  const log: string[] = []
  let i = 0
  const cursor = {
    columns: [{ name: 'N' }],
    warnings: [],
    async nextRows() {
      log.push('fetch')
      if (failAt === i) throw new Error('fetch failed')
      return blocks[i++] ?? []
    },
    async close() {
      log.push('close')
    },
  }
  return { cursor: cursor as unknown as Cursor, log, fetched: () => i }
}

const rowsOf = (from: number, n: number) => Array.from({ length: n }, (_, k) => ({ N: from + k }))

describe('RowStream', () => {
  it('opens on the first read, not before', async () => {
    let opened = 0
    const { cursor } = fakeCursor([])
    const stream = new RowStream(async () => {
      opened++
      return cursor
    })
    await new Promise((r) => setImmediate(r))
    expect(opened).toBe(0)
    for await (const _ of stream) void _
    expect(opened).toBe(1)
  })

  it('yields every row, emits columns first and closes the cursor at the end', async () => {
    const { cursor, log } = fakeCursor([rowsOf(1, 3), rowsOf(4, 2)])
    const stream = new RowStream(async () => cursor)
    const events: string[] = []
    stream.on('columns', () => events.push('columns'))
    const rows: unknown[] = []
    for await (const row of stream) {
      if (rows.length === 0) events.push('row')
      rows.push(row)
    }
    expect(rows).toEqual(rowsOf(1, 5))
    expect(events).toEqual(['columns', 'row'])
    expect(stream.columns).toEqual([{ name: 'N' }])
    expect(log.at(-1)).toBe('close')
  })

  it('closes the cursor when a loop is left early', async () => {
    const blocks = Array.from({ length: 100 }, (_, b) => rowsOf(b * 10, 10))
    const { cursor, log, fetched } = fakeCursor(blocks)
    const stream = new RowStream(async () => cursor)
    for await (const row of stream) if ((row as { N: number }).N === 5) break
    expect(log.at(-1)).toBe('close')
    expect(stream.destroyed).toBe(true)
    // Read ahead stays within the high water mark: a few blocks, not all 100.
    expect(fetched()).toBeLessThan(5)
  })

  it('fetches only as fast as a slow consumer reads', async () => {
    const blocks = Array.from({ length: 50 }, (_, b) => rowsOf(b * 4, 4))
    const { cursor, fetched } = fakeCursor(blocks)
    const stream = new RowStream(async () => cursor)
    let seen = 0
    let maxAhead = 0
    await pipeline(
      stream,
      new Writable({
        objectMode: true,
        highWaterMark: 1,
        write(_row, _enc, done) {
          seen++
          maxAhead = Math.max(maxAhead, fetched() * 4 - seen)
          setImmediate(done)
        },
      }),
    )
    expect(seen).toBe(200)
    // Buffered rows: the stream's 16, the writer's 1, plus one block in flight.
    expect(maxAhead).toBeLessThanOrEqual(24)
  })

  it('reports an open error as the loop exception', async () => {
    const stream = new RowStream(async () => {
      throw new Error('SQL0204N')
    })
    await expect(async () => {
      for await (const _ of stream) void _
    }).rejects.toThrow('SQL0204N')
  })

  it('reports a fetch error and closes the cursor', async () => {
    const { cursor, log } = fakeCursor([rowsOf(1, 2), rowsOf(3, 2)], 1)
    const stream = new RowStream(async () => cursor)
    const rows: unknown[] = []
    await expect(async () => {
      for await (const row of stream) rows.push(row)
    }).rejects.toThrow('fetch failed')
    expect(rows).toEqual(rowsOf(1, 2))
    expect(log.at(-1)).toBe('close')
  })

  it('closes a cursor whose open finishes after the stream was destroyed', async () => {
    const { cursor, log } = fakeCursor([rowsOf(1, 2)])
    let finishOpen!: (c: Cursor) => void
    const stream = new RowStream(() => new Promise<Cursor>((r) => (finishOpen = r)))
    stream.resume()
    await new Promise((r) => setImmediate(r))
    stream.destroy()
    finishOpen(cursor)
    await new Promise((r) => stream.once('close', r))
    expect(log).toEqual(['close'])
    expect(stream.columns).toBeUndefined()
  })

  it('needs no close when destroyed before any read', async () => {
    let opened = false
    const stream = new RowStream(async () => {
      opened = true
      return fakeCursor([]).cursor
    })
    stream.destroy()
    await new Promise((r) => stream.once('close', r))
    expect(opened).toBe(false)
  })
})

describe('row types', () => {
  // Typing only: these functions are never called.
  const conn = {} as Connection
  const later = <T>(f: () => T) => f

  it('gives object rows by default and array rows with rowMode: array', () => {
    expectTypeOf(later(() => conn.query('SELECT 1'))).returns.resolves.toEqualTypeOf<
      QueryResult<ObjectRow>
    >()
    expectTypeOf(
      later(() => conn.query('SELECT 1', [1], { blockSize: 1024 })),
    ).returns.resolves.toEqualTypeOf<QueryResult<ObjectRow>>()
    expectTypeOf(
      later(() => conn.query('SELECT 1', [1], { rowMode: 'array' })),
    ).returns.resolves.toEqualTypeOf<QueryResult<unknown[]>>()
    expectTypeOf(
      later(() => conn.query('SELECT 1', { rowMode: 'array' })),
    ).returns.resolves.toEqualTypeOf<QueryResult<unknown[]>>()
    const runtime: QueryOptions = {}
    expectTypeOf(later(() => conn.query('SELECT 1', runtime))).returns.resolves.toEqualTypeOf<
      QueryResult<ResultRow>
    >()
    expectTypeOf(later(() => conn.stream('SELECT 1', { rowMode: 'array' }))).returns.toEqualTypeOf<
      RowStream<unknown[]>
    >()
    expectTypeOf(later(() => conn.cursor('SELECT 1'))).returns.resolves.toEqualTypeOf<
      Cursor<ObjectRow>
    >()
  })

  it('lets callers name their row type', () => {
    interface Item {
      ID: number
      NAME: string | null
    }
    expectTypeOf(
      later(() => conn.query<Item>('SELECT ID, NAME FROM T')),
    ).returns.resolves.toEqualTypeOf<QueryResult<Item>>()
    expectTypeOf(
      later(() => conn.cursor<[number, string]>('SELECT 1, 2', [], { rowMode: 'array' })),
    ).returns.resolves.toEqualTypeOf<Cursor<[number, string]>>()
  })

  it('checks option names', () => {
    // @ts-expect-error a misspelt option is a type error
    later(() => conn.query('SELECT 1', [], { rowmode: 'array' }))
    // @ts-expect-error array rows cannot be typed as objects
    later(() => conn.query<Item2>('SELECT 1', [], { rowMode: 'array' }))
  })
})

interface Item2 {
  ID: number
}
