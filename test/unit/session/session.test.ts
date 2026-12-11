import { describe, expect, it } from 'vitest'
import { Db2ConnectionError } from '../../../src/errors'
import { CP, DdmWriter, readDdmObjects } from '../../../src/protocol/ddm'
import { DssType, decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
import { ddm, dss } from '../../helpers/ddm-build'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'

const options = normalizeOptions({
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  securityMechanism: 'USRIDPWD',
  trace: false,
})

const command = () => new DdmWriter().begin(CP.RDBCMM).end().finish()
const entry = () => ({ type: DssType.REQUEST, payload: command() })

/** A reply chain for one request with correlation id `id`. */
const reply = (id: number) =>
  dss(ddm(CP.ENDUOWRM, ddm(CP.SVRCOD, Buffer.from([0, 0]))), { type: 2, correlationId: id })

async function connected(extra: RoundTrip[] = []) {
  const server = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex'), ...extra])
  const session = await Session.open(server.transport, options)
  return { server, session }
}

describe('Session', () => {
  it('runs requests one at a time, in call order, with rising correlation ids', async () => {
    const { server, session } = await connected([
      { commands: [CP.RDBCMM], replies: [reply(5)] },
      { commands: [CP.RDBCMM], replies: [reply(6)] },
    ])
    const states: string[] = []
    const a = session.request([entry()])
    const b = session.request([entry()])
    states.push(session.state)
    const [ra, rb] = await Promise.all([a, b])
    expect(ra.repliesFor(5)).toHaveLength(1)
    expect(rb.repliesFor(6)).toHaveLength(1)
    expect(states).toEqual(['busy'])
    expect(session.state).toBe('ready')
    const ids = server.sent.slice(2).map((b) => decodeDssFrames(b)[0]!.correlationId)
    expect(ids).toEqual([5, 6])
  })

  it('fails the session and later requests when the connection drops', async () => {
    const { server, session } = await connected([{ commands: [CP.RDBCMM], replies: [] }])
    const closed = new Promise<Error | undefined>((resolve) => session.onClose(resolve))
    const pending = session.request([entry()])
    const queued = session.request([entry()])
    await new Promise((r) => setImmediate(r))
    server.peer.end()
    await expect(pending).rejects.toBeInstanceOf(Db2ConnectionError)
    await expect(queued).rejects.toMatchObject({ code: 'CLOSED' })
    expect(session.state).toBe('failed')
    expect(await closed).toBeInstanceOf(Db2ConnectionError)
  })

  it('fails the session when a request is aborted after it was sent', async () => {
    const { session } = await connected([{ commands: [CP.RDBCMM], replies: [] }])
    const controller = new AbortController()
    const pending = session.request([entry()], { signal: controller.signal })
    await new Promise((r) => setImmediate(r))
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
    expect(session.state).toBe('failed')
  })

  it('drops a queued request whose signal aborts before it starts, and keeps going', async () => {
    const { session } = await connected([{ commands: [CP.RDBCMM], replies: [reply(5)] }])
    const controller = new AbortController()
    controller.abort(new Error('never mind'))
    await expect(session.request([entry()], { signal: controller.signal })).rejects.toThrow(
      'never mind',
    )
    expect(session.state).toBe('ready')
    await expect(session.request([entry()])).resolves.toBeDefined()
  })

  it('closes after queued requests finish, and refuses new ones', async () => {
    const { server, session } = await connected([{ commands: [CP.RDBCMM], replies: [reply(5)] }])
    const pending = session.request([entry()])
    const closing = session.close()
    await expect(pending).resolves.toBeDefined()
    await closing
    expect(session.state).toBe('closed')
    expect(server.transport.closed).toBe(true)
    await expect(session.request([entry()])).rejects.toMatchObject({ code: 'CLOSED' })
    await session.close()
    await new Promise((resolve) => session.onClose(resolve))
  })

  it('times out a handshake the server never answers', async () => {
    const server = scriptedServer([{ commands: [CP.EXCSAT, CP.ACCSEC], replies: [] }])
    const opening = Session.open(server.transport, {
      ...options,
      connectTimeout: 20,
    } as typeof options)
    await expect(opening).rejects.toMatchObject({
      name: 'Db2ConnectionError',
      code: 'CONNECT_TIMEOUT',
    })
    expect(server.transport.closed).toBe(true)
  })

  it('attaches a reply with correlation id 0 to the request it explains', async () => {
    const mgrlvlrm = dss(
      ddm(
        CP.MGRLVLRM,
        ddm(CP.SVRCOD, Buffer.from([0, 8])),
        ddm(CP.MGRLVLLS, Buffer.from([0x14, 0xcc, 4, 0xb8])),
      ),
      { type: 2, correlationId: 0 },
    )
    const [first] = loadRoundTrips('session/connect-usridpwd.hex')
    const excsatrd = first!.replies[0]!
    const server = scriptedServer([{ commands: first!.commands, replies: [excsatrd, mgrlvlrm] }])
    const err = await Session.open(server.transport, options).catch((e: unknown) => e)
    expect(err).toMatchObject({ name: 'Db2ReplyError', reply: 'MGRLVLRM' })
    // The reply arrived chained after the EXCSATRD: check it was the second request's.
    expect(readDdmObjects(decodeDssFrames(excsatrd)[0]!.payload)[0]!.codePoint).toBe(CP.EXCSATRD)
  })

  it('fails an idle session when the server disconnects', async () => {
    const { server, session } = await connected()
    const closed = new Promise<Error | undefined>((resolve) => session.onClose(resolve))
    server.peer.end()
    expect(await closed).toMatchObject({ code: 'CLOSED_BY_SERVER' })
    expect(session.state).toBe('failed')
  })

  it('keeps the real error when an onClose listener throws', async () => {
    const { server, session } = await connected([{ commands: [CP.RDBCMM], replies: [] }])
    session.onClose(() => {
      throw new Error('listener bug')
    })
    const second = new Promise((resolve) => session.onClose(resolve))
    const pending = session.request([entry()])
    await new Promise((r) => setImmediate(r))
    const unhandled = new Promise((resolve) => process.once('uncaughtException', resolve))
    server.peer.end()
    await expect(pending).rejects.toBeInstanceOf(Db2ConnectionError)
    await second
    expect(await unhandled).toMatchObject({ message: 'listener bug' })
  })

  it('rejects a queued request as soon as its signal aborts', async () => {
    const { session } = await connected([{ commands: [CP.RDBCMM], replies: [] }])
    void session.request([entry()]).catch(() => {})
    const controller = new AbortController()
    const queued = session.request([entry()], { signal: controller.signal })
    controller.abort(new Error('gave up'))
    await expect(queued).rejects.toThrow('gave up')
    session.destroy()
  })

  it('maps an abort with a non-Error reason during the handshake to CONNECT_ABORTED', async () => {
    const server = scriptedServer([{ commands: [CP.EXCSAT, CP.ACCSEC], replies: [] }])
    const controller = new AbortController()
    const opening = Session.open(server.transport, {
      ...options,
      signal: controller.signal,
    } as typeof options)
    await new Promise((r) => setImmediate(r))
    controller.abort('user cancelled')
    await expect(opening).rejects.toMatchObject({ code: 'CONNECT_ABORTED' })
  })

  it('refuses a chain that expects no reply without breaking the session', async () => {
    const { server, session } = await connected()
    await expect(
      session.request([{ type: DssType.REQUEST_NO_REPLY, payload: command() }]),
    ).rejects.toThrow(RangeError)
    expect(session.state).toBe('ready')
    expect(server.sent).toHaveLength(2)
  })

  it('drops the connection when close() times out waiting for a request', async () => {
    const { session } = await connected([{ commands: [CP.RDBCMM], replies: [] }])
    const pending = session.request([entry()])
    await session.close({ timeout: 10 })
    await expect(pending).rejects.toMatchObject({ code: 'CLOSED' })
    expect(session.state).toBe('failed')
  })
})
