import { describe, expect, it } from 'vitest'
import { Db2SqlError } from '../../../src/errors'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
import { setSpecialRegisters, specialRegisterStatements } from '../../../src/statement'
import { dss } from '../../helpers/ddm-build'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'
import { nullSqlcard, sqlcard } from '../../helpers/sql-replies'

const options = normalizeOptions({
  host: 'db.example',
  database: 'TESTDB',
  user: 'db2inst1',
  password: 'password',
  securityMechanism: 'USRIDPWD',
  trace: false,
})
const FIRST_ID = 5

async function connected(extra: RoundTrip[]) {
  const server = scriptedServer([...loadRoundTrips('session/connect-usridpwd.hex'), ...extra])
  const session = await Session.open(server.transport, options)
  return { server, session }
}

/** One SQLCARD per EXCSQLSET, the last one ending the chain. */
const cards = (cs: Buffer[]) =>
  cs.map((c, i) => dss(c, { type: 3, correlationId: FIRST_ID + i, chained: i < cs.length - 1 }))

describe('specialRegisterStatements', () => {
  it('writes string constants, doubling quotes', () => {
    expect(
      specialRegisterStatements({
        schema: "O'Brien",
        path: ['SYSIBM', 'My Fns'],
        clientInfo: { application: 'bks', user: '', workstation: undefined },
      }),
    ).toEqual([
      "SET SCHEMA 'O''Brien'",
      "SET PATH = 'SYSIBM', 'My Fns'",
      "SET CLIENT USERID ''",
      "SET CLIENT APPLNAME 'bks'",
    ])
    expect(specialRegisterStatements({})).toEqual([])
  })

  it.each([
    [{ schema: '' }, /schema/],
    [{ path: [] }, /path/],
    [{ path: [''] }, /path/],
    [{ clientInfo: { user: 5 } }, /clientInfo.user/],
  ])('rejects %o', (registers, message) => {
    expect(() => specialRegisterStatements(registers as never)).toThrow(message)
  })
})

describe('setSpecialRegisters', () => {
  it('sends one EXCSQLSET per statement in one chain', async () => {
    const { server, session } = await connected([
      { commands: [CP.EXCSQLSET, CP.EXCSQLSET], replies: cards([nullSqlcard(), nullSqlcard()]) },
    ])
    await setSpecialRegisters(session, { schema: 'APP', clientInfo: { user: 'alice' } })
    expect(session.registers).toEqual({ schema: 'APP', clientInfo: { user: 'alice' } })
    const sent = decodeDssFrames(server.sent.at(-1)!).map((d) => [
      d.type,
      d.correlationId,
      readDdmObjects(d.payload)[0]!.codePoint,
    ])
    expect(sent).toEqual([
      [1, FIRST_ID, CP.EXCSQLSET],
      [3, FIRST_ID, CP.SQLSTT],
      [1, FIRST_ID + 1, CP.EXCSQLSET],
      [3, FIRST_ID + 1, CP.SQLSTT],
    ])
    expect(server.done()).toBe(true)
  })

  it('sends nothing when no register is given', async () => {
    const { server, session } = await connected([])
    await setSpecialRegisters(session, { clientInfo: {} })
    expect(server.done()).toBe(true)
  })

  it('reports a statement the server ignored (+799) as an error', async () => {
    const { session } = await connected([
      { commands: [CP.EXCSQLSET], replies: cards([sqlcard(799, '01527')]) },
    ])
    const err = await setSpecialRegisters(session, { schema: 'X' }).catch((e) => e)
    expect(err).toBeInstanceOf(Db2SqlError)
    expect(err).toMatchObject({ sqlcode: 799, sqlstate: '01527' })
    expect(session.state).toBe('ready')
  })

  it('throws a negative SQLCODE from a later statement', async () => {
    const { session } = await connected([
      {
        commands: [CP.EXCSQLSET, CP.EXCSQLSET],
        replies: cards([nullSqlcard(), sqlcard(-10, '42603')]),
      },
    ])
    await expect(setSpecialRegisters(session, { schema: 'X', path: ['Y'] })).rejects.toMatchObject({
      sqlcode: -10,
    })
    // The first statement went through and is remembered; the failed one is not.
    expect(session.registers).toEqual({ schema: 'X' })
  })
})
