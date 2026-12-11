import { describe, expect, it } from 'vitest'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { LobReference, fieldDescriptor } from '../../../src/protocol/fdoca'
import type { LobChunk } from '../../../src/protocol/commands'
import { Session, normalizeOptions } from '../../../src/session'
import { Cursor } from '../../../src/statement'
import { LobStream } from '../../../src/statement/lob-stream'
import { BlockLobs, lobFormat } from '../../../src/statement/lobs'
import type { ChunkSource } from '../../../src/statement/lobs'
import { ddm, dss, hex } from '../../helpers/ddm-build'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'
import { nullSqlcard } from '../../helpers/sql-replies'

const ccsids = { sbc: 1208, dbc: 1200, mbc: 1208 }
const blob = fieldDescriptor(0xc9, 0x8009)
const clob = fieldDescriptor(0xcf, 0x8009)
const dbclob = fieldDescriptor(0xcd, 0x8009)

/** A source serving `value` in chunks, counting reads; `generation` must match. */
function fakeSource(value: Buffer) {
  const reads: { maxBytes: number; first: boolean }[] = []
  let current = 0
  const read: ChunkSource = async (_ref, generation, maxBytes, first): Promise<LobChunk> => {
    if (generation !== current) throw new Error('expired reference')
    const at = reads.reduce((n, r) => n + r.maxBytes, 0)
    reads.push({ maxBytes, first })
    const data = value.subarray(at, at + maxBytes)
    return { data, last: at + data.length >= value.length }
  }
  return Object.assign(read, { reads, move: () => current++ })
}

const ref = (field = blob, length = 0) => new LobReference(field, length, hex('0102030405060708'))

async function text(stream: LobStream): Promise<string> {
  let s = ''
  for await (const c of stream) s += c
  return s
}

describe('BlockLobs', () => {
  it('reads a whole value in chunks, never past its length', async () => {
    const value = Buffer.alloc(20 * 1024 * 1024 + 5, 3)
    const source = fakeSource(value)
    const rows: unknown[][] = [[1, ref(blob, value.length)]]
    await new BlockLobs(source, 'buffer', ccsids).fill(rows, [fieldDescriptor(0x02, 4), blob])
    expect(value.equals(rows[0]![1] as Buffer)).toBe(true)
    expect(source.reads.map((r) => r.maxBytes)).toEqual([8 << 20, 8 << 20, (4 << 20) + 5])
    expect(source.reads.map((r) => r.first)).toEqual([true, false, false])
  })

  it('decodes character values; DBCLOB lengths count characters', async () => {
    const t = 'aé☃😀'
    const utf16 = Buffer.from(t, 'utf16le').swap16()
    const rows = [[ref(clob, Buffer.byteLength(t)), ref(dbclob, utf16.length / 2)]]
    const lobs = new BlockLobs(
      async (r) => ({ data: r.field === clob ? Buffer.from(t) : utf16, last: true }),
      'buffer',
      ccsids,
    )
    await lobs.fill(rows, [clob, dbclob])
    expect(rows[0]).toEqual([t, t])
  })

  it('refuses a value the server sends more or less of than the row said', async () => {
    const lobs = (value: Buffer, last: boolean) =>
      new BlockLobs(async () => ({ data: value, last }), 'buffer', ccsids)
    await expect(lobs(Buffer.alloc(3), true).fill([[ref(blob, 5)]], [blob])).rejects.toThrow(
      /byte 3 of 5/,
    )
    await expect(lobs(Buffer.alloc(0), false).fill([[ref(blob, 5)]], [blob])).rejects.toThrow(
      /byte 0 of 5/,
    )
  })

  it('streams every LOB cell, in memory or by reference', async () => {
    const value = Buffer.from('x'.repeat(3 * 1024 * 1024))
    const source = fakeSource(value)
    const rows: unknown[][] = [[Buffer.of(1, 2), 'inline', null, ref(clob, value.length)]]
    await new BlockLobs(source, 'stream', ccsids).fill(rows, [blob, clob, clob, clob])
    const [a, b, c, d] = rows[0]! as [LobStream, LobStream, null, LobStream]
    expect(a).toBeInstanceOf(LobStream)
    expect(a.length).toBe(2)
    expect(await text(b)).toBe('inline')
    expect(c).toBeNull()
    expect(d.length).toBe(value.length)
    expect(source.reads).toHaveLength(0) // nothing is read until the stream is
    expect(await text(d)).toBe(value.toString())
    expect(source.reads.map((r) => r.maxBytes)).toEqual([1 << 20, 1 << 20, 1 << 20])
  })

  it('expires unread streams when the cursor moves on, and waits for ones being read', async () => {
    const source = fakeSource(Buffer.alloc(3 << 20, 1))
    const lobs = new BlockLobs(source, 'stream', ccsids)
    const rows: unknown[][] = [[ref(blob, 3 << 20)], [ref(blob, 3 << 20)]]
    await lobs.fill(rows, [blob])
    const [reading, unread] = rows.map((r) => r[0] as LobStream)
    let got = 0
    reading!.on('data', (c: Buffer) => (got += c.length))
    const ended = new Promise((resolve) => reading!.on('end', resolve))
    await lobs.settle()
    // The stream being read finished before settle() returned.
    await ended
    expect(got).toBe(3 << 20)
    source.move()
    await expect(text(unread!)).rejects.toThrow(/can no longer be read/)
  })

  it('destroys streams being read when forced', async () => {
    const lobs = new BlockLobs(fakeSource(Buffer.alloc(4 << 20)), 'stream', ccsids)
    const rows: unknown[][] = [[ref(blob, 4 << 20)]]
    await lobs.fill(rows, [blob])
    const stream = rows[0]![0] as LobStream
    const failed = new Promise<Error>((resolve) => stream.on('error', resolve))
    stream.once('data', () => stream.pause())
    await new Promise((r) => setTimeout(r, 10))
    await lobs.settle(true)
    expect((await failed).message).toMatch(/closed before this LOB stream was read/)
  })

  it('a forced settle never emits an error no one listens for', async () => {
    const lobs = new BlockLobs(fakeSource(Buffer.alloc(4 << 20)), 'stream', ccsids)
    const rows: unknown[][] = [[ref(blob, 4 << 20)], [Buffer.of(1)], [ref(blob, 4 << 20)]]
    await lobs.fill(rows, [blob])
    const [piped, inMemory, unread] = rows.map((r) => r[0] as LobStream)
    // Claimed with no 'error' listener: the way pipe() leaves a source.
    piped!.once('data', () => piped!.pause())
    await new Promise((r) => setTimeout(r, 10))
    piped!.removeAllListeners('data')
    const errors: unknown[] = []
    process.on('uncaughtException', (e) => errors.push(e))
    await lobs.settle(true)
    await new Promise((r) => setTimeout(r, 10))
    process.removeAllListeners('uncaughtException')
    expect(errors).toEqual([])
    expect(piped!.destroyed).toBe(true)
    expect(inMemory!.destroyed).toBe(false)
    await expect(text(unread!)).rejects.toThrow(/can no longer be read/)
  })

  it('abort() stops a stalled stream at once, so settle() can finish', async () => {
    const lobs = new BlockLobs(fakeSource(Buffer.alloc(4 << 20)), 'stream', ccsids)
    const rows: unknown[][] = [[ref(blob, 4 << 20)]]
    await lobs.fill(rows, [blob])
    const stream = rows[0]![0] as LobStream
    stream.on('error', () => {})
    stream.once('data', () => stream.pause())
    await new Promise((r) => setTimeout(r, 10))
    const settled = lobs.settle()
    lobs.abort()
    await settled
    expect(stream.destroyed).toBe(true)
  })

  it('asks for every value past 12 KiB by reference when streaming', () => {
    expect(lobFormat('stream')).toEqual({ smallBytes: 12288, mediumBytes: 12288 })
    expect(lobFormat('buffer')).toEqual({ smallBytes: 12288, mediumBytes: 1 << 20 })
  })
})

// --- A cursor reading by reference from a scripted server ---

const options = normalizeOptions({
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  securityMechanism: 'USRIDPWD',
  trace: false,
})
const FIRST_ID = 5

const QRYDSC = hex(
  '0c 76 d0 02 00 04 c9 80 09 cf 80 09 09 71 e0 54 00 01 d0 00 01 06 71 f0 e0 00 00',
)
/** One row: ID 3, a 6-byte BLOB and a 4-byte CLOB, both by reference. */
const QRYDTA = hex(`ff 00 03 00 00 00
  00 03 00 00 00 00 00 00 00 06 ff ff ff ff 22 41 3e 3a
  00 03 00 00 00 00 00 00 00 04 fe ff ff ff 23 41 3e 3a`)
const svrcod = ddm(CP.SVRCOD, hex('0000'))
const openReply = readDdmObjects(
  Buffer.concat([
    ddm(CP.OPNQRYRM, svrcod, ddm(CP.QRYINSID, hex('0000000000000001'))),
    ddm(CP.QRYDSC, QRYDSC),
    ddm(CP.QRYDTA, QRYDTA),
  ]),
)
const chunk = (id: number, data: string, last: boolean) => [
  dss(ddm(CP.EXTDTA, hex(`00${data}`)), {
    type: 3,
    correlationId: id,
    chained: true,
    sameCorrelator: true,
  }),
  dss(ddm(CP.ENDDTARM, svrcod, ...(last ? [ddm(CP.ENDDTA, hex('f1'))] : [])), {
    type: 2,
    correlationId: id,
  }),
]
const endOfQuery = (id: number) => [
  dss(ddm(CP.ENDQRYRM, ddm(CP.SVRCOD, hex('0004'))), {
    type: 2,
    correlationId: id,
    chained: true,
    sameCorrelator: true,
  }),
  dss(nullSqlcard(), { type: 3, correlationId: id }),
]

async function openCursor(trips: RoundTrip[], lobs: 'buffer' | 'stream') {
  const server = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex'), ...trips])
  const session = await Session.open(server.transport, options)
  session.autocommit = false
  const section = session.sections.acquire()
  const target = { rdbnam: 'TESTDB', section, ddmCodec: session.sql.ddmCodec }
  const columns = ['ID', 'B', 'C'].map((name) => ({ name }) as never)
  const cursor = await Cursor.fromOpenReplies(session, target, columns, openReply, { lobs }, () =>
    session.sections.release(section),
  )
  return { server, session, cursor }
}

const sentCommands = (sent: Buffer[]) =>
  sent.map((b) => decodeDssFrames(b).map((d) => readDdmObjects(d.payload)[0]!.codePoint))

describe('Cursor and LOB references', () => {
  it('reads referenced values whole before handing out the row', async () => {
    const { server, cursor } = await openCursor(
      [
        { commands: [CP.GETNXTCHK], replies: chunk(FIRST_ID, '616263646566', true) },
        { commands: [CP.GETNXTCHK], replies: chunk(FIRST_ID + 1, '77787978', true) },
        { commands: [CP.CNTQRY], replies: endOfQuery(FIRST_ID + 2) },
      ],
      'buffer',
    )
    expect(await cursor.next()).toEqual({ ID: 3, B: Buffer.from('abcdef'), C: 'wxyx' })
    expect(await cursor.next()).toBeUndefined()
    expect(server.done()).toBe(true)
  })

  it('reads a streamed value only when it is read, before the next fetch', async () => {
    const { server, cursor } = await openCursor(
      [
        { commands: [CP.GETNXTCHK], replies: chunk(FIRST_ID, '616263646566', true) },
        { commands: [CP.CNTQRY], replies: endOfQuery(FIRST_ID + 1) },
      ],
      'stream',
    )
    const row = (await cursor.next()) as { B: LobStream; C: LobStream }
    const chunks: Buffer[] = []
    for await (const c of row.B) chunks.push(c as Buffer)
    expect(Buffer.concat(chunks).toString()).toBe('abcdef')
    expect(await cursor.next()).toBeUndefined()
    // C was never read: no GETNXTCHK for it, and it can no longer be.
    await expect(text(row.C)).rejects.toThrow(/can no longer be read/)
    expect(
      sentCommands(server.sent)
        .flat()
        .filter((c) => c === CP.GETNXTCHK),
    ).toHaveLength(1)
    expect(server.done()).toBe(true)
  })
})
