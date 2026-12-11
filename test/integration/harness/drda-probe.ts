import net from 'node:net'
import tls from 'node:tls'
import { walkDss } from '../../../src/trace'
import type { TraceObject } from '../../../src/trace'
import { ddm, dss } from '../../helpers/ddm-build'
import type { Db2TestServer } from './config'

/**
 * A hand-built DRDA probe, independent of the driver: send EXCSAT (and
 * optionally ACCSEC) and read the reply. The harness uses it to tell when
 * Db2 is really listening, since Docker accepts connections on a mapped port
 * before anything inside the container does.
 */

export interface ProbeOptions {
  tls?: boolean
  /** Also send ACCSEC asking for this security mechanism (DDM: SECMEC). */
  secmec?: number
  timeoutMs?: number
}

export interface ProbeReply {
  bytes: Buffer
  /** Top-level reply objects, e.g. EXCSATRD (X'1443'), ACCSECRD (X'14AC'). */
  objects: TraceObject[]
  /** TLS protocol, when the probe used TLS. */
  tlsProtocol?: string
}

const CP = {
  EXCSAT: 0x1041,
  EXTNAM: 0x115e,
  MGRLVLLS: 0x1404,
  ACCSEC: 0x106d,
  SECMEC: 0x11a2,
  RDBNAM: 0x2110,
}

/** Manager levels the driver will ask for: AGENT, SQLAM, RDB, SECMGR, CMNTCPIP, UNICODEMGR. */
const MANAGER_LEVELS = [
  [0x1403, 7],
  [0x2407, 7],
  [0x240f, 7],
  [0x1440, 7],
  [0x1474, 5],
  [0x1c08, 1208],
] as const

export function buildProbeRequest(database: string, secmec?: number): Buffer {
  const levels = Buffer.alloc(MANAGER_LEVELS.length * 4)
  MANAGER_LEVELS.forEach(([cp, level], i) => {
    levels.writeUInt16BE(cp, i * 4)
    levels.writeUInt16BE(level, i * 4 + 2)
  })
  const excsat = ddm(CP.EXCSAT, ddm(CP.EXTNAM, ebcdic('db2node-probe')), ddm(CP.MGRLVLLS, levels))
  if (secmec === undefined) return dss(excsat)
  const mech = Buffer.alloc(2)
  mech.writeUInt16BE(secmec)
  const accsec = ddm(CP.ACCSEC, ddm(CP.SECMEC, mech), ddm(CP.RDBNAM, ebcdic(database.padEnd(18))))
  return Buffer.concat([
    dss(excsat, { chained: true, correlationId: 1 }),
    dss(accsec, { correlationId: 2 }),
  ])
}

/** Send the probe and resolve with the complete reply chain. */
export function probeDrda(server: Db2TestServer, options: ProbeOptions = {}): Promise<ProbeReply> {
  const timeoutMs = options.timeoutMs ?? 10_000
  return new Promise((resolve, reject) => {
    const socket = openSocket(server, options.tls ?? false)
    const chunks: Buffer[] = []
    const fail = (err: Error) => {
      socket.destroy()
      reject(err)
    }
    socket.setTimeout(timeoutMs, () => fail(new Error(`no DRDA reply within ${timeoutMs} ms`)))
    socket.once('error', fail)
    socket.once('close', () => fail(new Error('connection closed before a complete reply')))
    socket.once(options.tls ? 'secureConnect' : 'connect', () => {
      socket.write(buildProbeRequest(server.database, options.secmec))
    })
    socket.on('data', (data: Buffer) => {
      chunks.push(data)
      const bytes = Buffer.concat(chunks)
      const status = chainStatus(bytes)
      if (status === 'partial') return
      if (status === 'invalid')
        return fail(new Error(`reply is not DRDA: ${bytes.subarray(0, 16).toString('hex')}`))
      const objects = walkDss(bytes).flatMap((f) => f.objects)
      const tlsProtocol =
        socket instanceof tls.TLSSocket ? (socket.getProtocol() ?? undefined) : undefined
      socket.removeAllListeners('close')
      socket.end()
      resolve({ bytes, objects, ...(tlsProtocol ? { tlsProtocol } : {}) })
    })
  })
}

function openSocket(server: Db2TestServer, useTls: boolean): net.Socket {
  if (!useTls) return net.connect({ host: server.host, port: server.port })
  if (!server.tls) throw new Error(`${server.profile} server has no TLS listener`)
  return tls.connect({
    host: server.host,
    port: server.tls.port,
    servername: server.tls.servername,
    ...(server.tls.ca ? { ca: server.tls.ca } : {}),
  })
}

/** Whether `bytes` holds a whole reply chain: complete DSSs, the last one not chained. */
export function chainStatus(bytes: Buffer): 'complete' | 'partial' | 'invalid' {
  let pos = 0
  while (pos < bytes.length) {
    if (bytes.length - pos < 6) return 'partial'
    if (bytes[pos + 2] !== 0xd0) return 'invalid'
    const length = bytes.readUInt16BE(pos)
    // Continued (>32 KB) DSSs never appear in probe replies.
    if (length & 0x8000 || length < 6) return 'invalid'
    if (pos + length > bytes.length) return 'partial'
    const chained = (bytes[pos + 3]! & 0x40) !== 0
    pos += length
    if (!chained) return pos === bytes.length ? 'complete' : 'invalid'
  }
  return 'partial'
}

/**
 * Retry the probe until the server answers. Db2 restarts during setup and
 * after configuration, so refused and reset connections are expected for a while.
 */
export async function waitForDrda(
  server: Db2TestServer,
  options: ProbeOptions & { totalMs?: number } = {},
): Promise<ProbeReply> {
  const deadline = Date.now() + (options.totalMs ?? 180_000)
  let last: unknown
  while (Date.now() < deadline) {
    try {
      return await probeDrda(server, { ...options, timeoutMs: 5_000 })
    } catch (err) {
      last = err
      await new Promise((r) => setTimeout(r, 1_000))
    }
  }
  const where = options.tls ? `TLS port ${server.tls?.port}` : `port ${server.port}`
  throw new Error(`Db2 did not answer on ${where}: ${String(last)}`)
}

/** Value of a 2-byte parameter in a reply object, e.g. SECMEC in ACCSECRD. */
export function uint16Params(object: TraceObject, codePoint: number): number[] {
  return (object.children ?? [])
    .filter((c) => c.codePoint === codePoint)
    .flatMap((c) => {
      const out: number[] = []
      for (let i = 0; i + 1 < c.data.length; i += 2) out.push((c.data[i]! << 8) | c.data[i + 1]!)
      return out
    })
}

// CCSID 500 for the characters probe names use. The real codec is src/encoding.
const EBCDIC_RANGES: [string, number][] = [
  ['abcdefghi', 0x81],
  ['jklmnopqr', 0x91],
  ['stuvwxyz', 0xa2],
  ['ABCDEFGHI', 0xc1],
  ['JKLMNOPQR', 0xd1],
  ['STUVWXYZ', 0xe2],
  ['0123456789', 0xf0],
]
const EBCDIC = new Map<string, number>([
  [' ', 0x40],
  ['-', 0x60],
  ['_', 0x6d],
  ...EBCDIC_RANGES.flatMap(([chars, start]) =>
    [...chars].map((c, i) => [c, start + i] as [string, number]),
  ),
])

export function ebcdic(text: string): Buffer {
  return Buffer.from(
    [...text].map((c) => {
      const b = EBCDIC.get(c)
      if (b === undefined) throw new Error(`no EBCDIC mapping for "${c}" in probe`)
      return b
    }),
  )
}
