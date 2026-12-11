import { Db2Error, Db2ProtocolError } from '../errors'
import { chunkDecoder } from '../encoding'
import { LobReference, charCodec } from '../protocol/fdoca'
import type { FieldDescriptor, SessionCcsids } from '../protocol/fdoca'
import type { LobChunk } from '../protocol/commands'
import type { LobFormat } from '../protocol/commands'
import type { Row } from '../protocol/sql'
import { LobStream } from './lob-stream'

/** How a cursor returns LOB and XML values: whole (`Buffer`/`string`) or as `LobStream`s. */
export type LobMode = 'buffer' | 'stream'

/**
 * DYNDTAFMT thresholds, as IBM's JDBC driver asks for them: values up to
 * 12 KiB come inside the row; when reading whole values, values up to
 * 1 MiB come as EXTDTA with the rows; larger ones (and, when streaming,
 * every value past 12 KiB) stay on the server and are read in chunks.
 */
export function lobFormat(mode: LobMode): LobFormat {
  const smallBytes = 12 * 1024
  return { smallBytes, mediumBytes: mode === 'stream' ? smallBytes : 1024 * 1024 }
}

/** Bytes per GETNXTCHK: for a stream, and for a value read whole. */
const STREAM_CHUNK = 1024 * 1024
const WHOLE_CHUNK = 8 * 1024 * 1024

/**
 * Reads one chunk of a LOB left on the server, through the cursor that
 * returned it; fails once the cursor has moved past `generation`.
 */
export type ChunkSource = (
  reference: LobReference,
  generation: number,
  maxBytes: number,
  first: boolean,
) => Promise<LobChunk>

const wireBytes = (r: LobReference) => (r.field.charset === 'dbc' ? r.length * 2 : r.length)

/** Reads a reference's bytes in order, checking that the server keeps to the length. */
function chunkReader(source: ChunkSource, ref: LobReference, generation: number, size: number) {
  const total = wireBytes(ref)
  let got = 0
  return {
    get done() {
      return got >= total
    },
    async next(): Promise<Buffer> {
      const { data, last } = await source(ref, generation, Math.min(size, total - got), got === 0)
      got += data.length
      if (got > total || (data.length === 0 && !last) || (last && got < total)) {
        throw new Db2ProtocolError(`LOB chunk ends at byte ${got} of ${total}`)
      }
      return data
    },
  }
}

/**
 * The LOB cells of a cursor's current block. Reading whole values, they
 * are fetched before the rows are returned; streaming, each becomes a
 * `LobStream` that reads its chunks while the cursor stays on the block.
 */
export class BlockLobs {
  /** Bumped whenever the cursor moves to another block; older references are dead. */
  generation = 0
  private streams: LobStream[] = []
  /** The streams a running settle() waits for. */
  private settling: LobStream[] = []

  constructor(
    private readonly source: ChunkSource,
    private readonly mode: LobMode,
    private readonly ccsids: SessionCcsids,
    /** The session the cursor reads through; tagged on streams read by reference. */
    private readonly owner?: object,
  ) {}

  /** Replace the LOB cells of `rows` (in place) with whole values or streams. */
  async fill(rows: Row[], fields: readonly FieldDescriptor[] = []): Promise<void> {
    const columns = fields.flatMap((f, i) => (f.kind === 'lob' ? [i] : []))
    if (columns.length === 0) return
    for (const row of rows) {
      for (const i of columns) {
        const value = row[i]
        if (value === null || value === undefined) continue
        if (this.mode === 'stream') row[i] = this.stream(value)
        else if (value instanceof LobReference) row[i] = await this.whole(value)
      }
    }
  }

  /**
   * Before the cursor fetches again or closes: streams no one has started
   * reading expire (reading them later fails), and the ones being read are
   * waited for; with `force` those are destroyed instead.
   */
  async settle(force = false): Promise<void> {
    const streams = this.streams
    this.streams = []
    for (const s of streams) {
      if (!s.claimed) s.expire(lobExpired())
    }
    if (force) destroyClaimed(streams)
    this.settling = streams
    try {
      await Promise.all(streams.map((s) => s.fetched))
    } finally {
      this.settling = []
    }
    this.generation++
  }

  /** Stop the streams being read now (a forced close), without waiting for the cursor. */
  abort(): void {
    destroyClaimed([...this.settling, ...this.streams])
  }

  private async whole(ref: LobReference): Promise<Buffer | string> {
    const reader = chunkReader(this.source, ref, this.generation, WHOLE_CHUNK)
    const parts: Buffer[] = []
    while (!reader.done) parts.push(await reader.next())
    const bytes = Buffer.concat(parts)
    return ref.field.charset === 'binary' ? bytes : charCodec(ref.field, this.ccsids).decode(bytes)
  }

  private stream(value: unknown): LobStream {
    if (Buffer.isBuffer(value) || typeof value === 'string') return LobStream.of(value)
    if (!(value instanceof LobReference)) throw new Db2ProtocolError('unexpected LOB cell value')
    const ref = value
    const reader = chunkReader(this.source, ref, this.generation, STREAM_CHUNK)
    const binary = ref.field.charset === 'binary'
    const decode = binary ? undefined : chunkDecoder(charCodec(ref.field, this.ccsids))
    let ended = false
    const stream = new LobStream(ref.length, !binary, async () => {
      // A decoded piece can be empty (a character cut in two): read on.
      while (!ended) {
        if (reader.done) {
          ended = true
          const rest = decode?.(new Uint8Array(0), true)
          return rest ? rest : null
        }
        const data = await reader.next()
        if (!decode) return data
        const text = decode(data, false)
        if (text) return text
      }
      return null
    })
    stream.owner = this.owner
    this.streams.push(stream)
    return stream
  }
}

/**
 * Destroy streams a reader is still reading. With an error only when
 * someone listens for it: an `'error'` event no one handles would crash
 * the process; without one, readers see the stream close early.
 */
function destroyClaimed(streams: readonly LobStream[]): void {
  for (const s of streams) {
    if (s.finished || !s.claimed || s.destroyed) continue
    if (s.listenerCount('error') > 0) s.destroy(new Db2Error(CLOSED_EARLY))
    else s.destroy()
  }
}

const CLOSED_EARLY = 'the cursor was closed before this LOB stream was read'

export function lobExpired(): Db2Error {
  return new Db2Error(
    'the LOB stream can no longer be read: the cursor fetched more rows or closed before it was started. Read a row’s LOB streams before asking for more rows.',
  )
}
