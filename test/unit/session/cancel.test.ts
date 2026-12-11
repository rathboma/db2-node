import { describe, expect, it } from 'vitest'
import { Db2ConnectionError, Db2SqlError } from '../../../src/errors'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
import { createMemoryTransport } from '../../../src/transport'
import { executeImmediate } from '../../../src/statement'
import { ddm, dss } from '../../helpers/ddm-build'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import { endChain, enduowReplies, excsqlimmReplies, sqlcard } from '../../helpers/sql-replies'

const options = normalizeOptions({
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  securityMechanism: 'USRIDPWD',
  trace: false,
  autocommit: false,
})
const FIRST_ID = 5
const tick = () => new Promise((r) => setTimeout(r, 5))

/** A connector whose server answers EXCSAT + INTRDBRQS; `onInterrupt` sees each one. */
function interruptServer(onInterrupt: (token: Buffer) => void, answer = true) {
  const sent: Buffer[] = []
  const connector = async () => {
    const { transport, peer } = createMemoryTransport({ trace: false })
    peer.onWrite((bytes) => {
      sent.push(Buffer.from(bytes))
      const frames = decodeDssFrames(bytes)
      const intr = readDdmObjects(frames[1]!.payload)[0]!
      const token = readDdmObjects(intr.data).find((p) => p.codePoint === CP.RDBINTTKN)!
      onInterrupt(Buffer.from(token.data))
      if (!answer) return
      peer.send(dss(ddm(CP.EXCSATRD), { type: 3, correlationId: 1, chained: true }))
      peer.send(
        dss(ddm(CP.CMDCMPRM, ddm(CP.SVRCOD, Buffer.from([0, 0]))), { type: 2, correlationId: 2 }),
      )
    })
    return transport
  }
  return { connector, sent }
}

/** A session whose server answers the statement only once interrupted. */
async function waitingStatement(answer = true) {
  const server = scriptedServer([
    ...loadRoundTrips('session/connect-usridpwd.hex'),
    { commands: [CP.EXCSQLIMM], replies: [] },
  ])
  const interrupts: Buffer[] = []
  const reply = endChain(excsqlimmReplies(FIRST_ID, sqlcard(-952, '57014'), false))
  const { connector } = interruptServer((token) => {
    interrupts.push(token)
    if (answer) for (const frame of reply) server.peer.send(frame)
  }, answer)
  const session = await Session.open(server.transport, options, connector)
  return { session, server, interrupts }
}

describe('cancelling a running request', () => {
  it('interrupts with the session token and keeps the session usable', async () => {
    const { session, interrupts } = await waitingStatement()
    const running = executeImmediate(session, 'UPDATE T SET A = 1')
    await tick()
    expect(session.cancel()).toBe(true)
    const err = await running.catch((e) => e)
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({ code: 'CANCELLED', sqlcode: -952 })
    expect(interrupts.map((t) => t.toString('hex'))).toEqual([
      Buffer.from(session.server.interruptToken ?? []).toString('hex'),
    ])
    expect(session.state).toBe('ready')
    expect(session.cancel()).toBe(false)
  })

  it('interrupts when the request signal aborts', async () => {
    const { session, interrupts } = await waitingStatement()
    const controller = new AbortController()
    const running = executeImmediate(session, 'UPDATE T SET A = 1', { signal: controller.signal })
    await tick()
    controller.abort(new Error('stop'))
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(interrupts).toHaveLength(1)
    expect(session.state).toBe('ready')
  })

  it('fails the session when the server does not stop within the grace period', async () => {
    const { session } = await waitingStatement(false)
    session.cancelGrace = 30
    const running = executeImmediate(session, 'UPDATE T SET A = 1')
    await tick()
    session.cancel()
    const err = await running.catch((e) => e)
    expect(err).toBeInstanceOf(Db2ConnectionError)
    expect(session.state).toBe('failed')
  })

  it('fails the session after the replies when the interrupt itself fails', async () => {
    const server = scriptedServer([
      ...loadRoundTrips('session/connect-usridpwd.hex'),
      { commands: [CP.EXCSQLIMM], replies: [] },
    ])
    const reply = endChain(excsqlimmReplies(FIRST_ID, sqlcard(0, '00000', 1), false))
    const connector = async () => {
      // The statement finishes on its own; the interrupt connection then breaks.
      for (const frame of reply) server.peer.send(frame)
      await tick()
      throw new Error('cannot reach the server')
    }
    const session = await Session.open(server.transport, options, connector)
    const running = executeImmediate(session, 'UPDATE T SET A = 1')
    await tick()
    session.cancel()
    expect(await running).toMatchObject({ rowCount: 1 })
    expect(session.state).toBe('failed')
  })

  it('fails the session when it cannot interrupt (no connector)', async () => {
    const server = scriptedServer([
      ...loadRoundTrips('session/connect-usridpwd.hex'),
      { commands: [CP.EXCSQLIMM], replies: [] },
    ])
    const session = await Session.open(server.transport, options)
    const running = executeImmediate(session, 'UPDATE T SET A = 1')
    await tick()
    session.cancel()
    await expect(running).rejects.toMatchObject({ name: 'Db2CancelledError', code: 'CANCELLED' })
    expect(session.state).toBe('failed')
  })

  it('does not touch queued requests, and holds them until the interrupt is answered', async () => {
    const server = scriptedServer([
      ...loadRoundTrips('session/connect-usridpwd.hex'),
      { commands: [CP.EXCSQLIMM], replies: [] },
      { commands: [CP.RDBCMM], replies: enduowReplies(FIRST_ID + 1) },
    ])
    let answerInterrupt = () => {}
    const reply = endChain(excsqlimmReplies(FIRST_ID, sqlcard(-952, '57014'), false))
    const connector = async () => {
      const { transport, peer } = createMemoryTransport({ trace: false })
      peer.onWrite(() => {
        // The statement's replies come at once; the interrupt is confirmed later.
        for (const frame of reply) server.peer.send(frame)
        answerInterrupt = () => {
          peer.send(dss(ddm(CP.EXCSATRD), { type: 3, correlationId: 1, chained: true }))
          peer.send(
            dss(ddm(CP.CMDCMPRM, ddm(CP.SVRCOD, Buffer.from([0, 0]))), {
              type: 2,
              correlationId: 2,
            }),
          )
        }
      })
      return transport
    }
    const session = await Session.open(server.transport, options, connector)
    const running = executeImmediate(session, 'UPDATE T SET A = 1').catch((e) => e)
    const queuedCommit = session.request([{ type: 1, payload: ddm(CP.RDBCMM) }])
    await tick()
    session.cancel()
    await tick()
    expect(server.sent).toHaveLength(loadRoundTrips('session/connect-usridpwd.hex').length + 1)
    answerInterrupt()
    expect(await running).toMatchObject({ code: 'CANCELLED' })
    await queuedCommit
    expect(server.done()).toBe(true)
  })
})
