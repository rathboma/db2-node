import { describe, expect, it } from 'vitest'
import { Db2BatchError, Db2SqlError } from '../../../src/errors'
import { CP, readDdmObjects } from '../../../src/protocol/ddm'
import { decodeDssFrames } from '../../../src/protocol/dss'
import { Session, normalizeOptions } from '../../../src/session'
import { serverMessageSql } from '../../../src/statement'
import { runBatch } from '../../../src/statement/batch'
import { sectionTarget } from '../../../src/statement/prepared-statement'
import { loadRoundTrips, scriptedServer } from '../../helpers/scripted-server'
import type { RoundTrip } from '../../helpers/scripted-server'
import { endChain, enduowReplies, excsqlimmReplies, sqlcard } from '../../helpers/sql-replies'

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
  const target = sectionTarget(session, session.sections.acquire())
  return { server, session, target }
}

const commandsSent = (bytes: Buffer) =>
  decodeDssFrames(bytes)
    .filter((d) => d.type === 1)
    .map((d) => readDdmObjects(d.payload)[0]!.codePoint)

describe('runBatch', () => {
  it('chains one EXCSQLSTT per row, a commit per round trip, and sums the counts', async () => {
    const { server, session, target } = await connected([
      {
        commands: [CP.EXCSQLSTT, CP.EXCSQLSTT, CP.RDBCMM],
        replies: [
          ...excsqlimmReplies(FIRST_ID, sqlcard(0, '00000', 1)),
          ...excsqlimmReplies(FIRST_ID + 1, sqlcard(0, '00000', 2)),
          ...enduowReplies(FIRST_ID + 2),
        ],
      },
      {
        commands: [CP.EXCSQLSTT, CP.RDBCMM],
        replies: [
          ...excsqlimmReplies(FIRST_ID + 3, sqlcard(0, '00000', 3)),
          ...enduowReplies(FIRST_ID + 4),
        ],
      },
    ])
    const result = await runBatch(session, target, [], [[], [], []], { rowsPerRequest: 2 })
    expect(result).toEqual({ rowCounts: [1, 2, 3], rowCount: 6, warnings: [] })
    expect(commandsSent(server.sent.at(-2)!)).toEqual([CP.EXCSQLSTT, CP.EXCSQLSTT, CP.RDBCMM])
    expect(server.done()).toBe(true)
  })

  it('runs the rest of the round trip after a failed row, then throws Db2BatchError', async () => {
    const { server, session, target } = await connected([
      {
        commands: [CP.EXCSQLSTT, CP.EXCSQLSTT, CP.EXCSQLSTT],
        replies: endChain([
          ...excsqlimmReplies(FIRST_ID, sqlcard(0, '00000', 1)),
          ...excsqlimmReplies(FIRST_ID + 1, sqlcard(-803, '23505', 0, ['1', 'T']), false),
          ...excsqlimmReplies(FIRST_ID + 2, sqlcard(0, '00000', 1)),
        ]),
      },
    ])
    session.autocommit = false
    const err = await runBatch(session, target, [], [[], [], [], []], { rowsPerRequest: 3 }).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(Db2BatchError)
    const batch = err as Db2BatchError
    expect(batch.rowCounts).toEqual([1, undefined, 1, undefined])
    expect(batch.errors.map((e) => [e.index, e.error.sqlcode])).toEqual([[1, -803]])
    expect(batch.errors[0]!.error).toBeInstanceOf(Db2SqlError)
    expect(batch.message).toMatch(/^batch row 1 failed: SQL0803N/)
    expect(server.done()).toBe(true)
  })

  it('drops the counts of rows a deadlock rolled back with the unit of work', async () => {
    const { session, target } = await connected([
      {
        commands: [CP.EXCSQLSTT, CP.EXCSQLSTT, CP.EXCSQLSTT],
        replies: endChain([
          ...excsqlimmReplies(FIRST_ID, sqlcard(0, '00000', 1)),
          ...excsqlimmReplies(FIRST_ID + 1, sqlcard(-911, '40001', 0, ['2']), false),
          ...excsqlimmReplies(FIRST_ID + 2, sqlcard(0, '00000', 1)),
        ]),
      },
    ])
    session.autocommit = false
    const err = (await runBatch(session, target, [], [[], [], []]).catch(
      (e: unknown) => e,
    )) as Db2BatchError
    expect(err.rowCounts).toEqual([undefined, undefined, 1])
  })

  it('checks rowsPerRequest and does nothing for no rows', async () => {
    const { session, target } = await connected([])
    await expect(runBatch(session, target, [], [[]], { rowsPerRequest: 0 })).rejects.toThrow(
      RangeError,
    )
    expect(await runBatch(session, target, [], [])).toEqual({
      rowCounts: [],
      rowCount: 0,
      warnings: [],
    })
  })
})

describe('serverMessageSql', () => {
  const err = (sqlcode: number, tokens: string[]) =>
    new Db2SqlError({ sqlcode, sqlstate: '42704', tokens })

  it('asks SQLERRM for the message with the tokens', () => {
    expect(serverMessageSql(err(-204, ['DB2INST1.NOPE']))).toBe(
      "VALUES SYSPROC.SQLERRM('SQL204', 'DB2INST1.NOPE', ';', 'en_US', 1)",
    )
    expect(serverMessageSql(err(-104, ["'", 'a;b', 'c']))).toBe(
      "VALUES SYSPROC.SQLERRM('SQL104', '''|a;b|c', '|', 'en_US', 1)",
    )
  })

  it('gives up on tokens SQLERRM cannot take', () => {
    expect(serverMessageSql(err(-104, ['x'.repeat(71)]))).toBeUndefined()
  })
})
