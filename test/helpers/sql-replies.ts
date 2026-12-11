import { CP } from '../../src/protocol/ddm'
import { ddm, dss } from './ddm-build'

// Reply DSSs for SQL commands, in the shape Db2 LUW sends them (see
// test/fixtures/recorded/execute-immediate.hex).

const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff])

/** An SQLCARD with SQLCODE, SQLSTATE, SQLERRD3 and tokens, little-endian. */
export function sqlcard(sqlcode: number, sqlstate = '00000', rowCount = 0, tokens: string[] = []) {
  const head = Buffer.alloc(5)
  head.writeInt32LE(sqlcode, 1)
  const errd = Buffer.alloc(24)
  errd.writeInt32LE(rowCount, 8)
  const mc = Buffer.from(tokens.join('\xff'), 'latin1')
  return ddm(
    CP.SQLCARD,
    head,
    Buffer.from(`${sqlstate}SQLRI01F`),
    Buffer.from([0]),
    errd,
    Buffer.from(' '.repeat(11)),
    u16(6),
    Buffer.from('TESTDB'),
    u16(mc.length),
    mc,
    u16(0),
    Buffer.from([0xff]),
  )
}

export const nullSqlcard = () => ddm(CP.SQLCARD, Buffer.from([0xff]))

const rm = (cp: number, svrcod: number, ...params: Buffer[]) =>
  ddm(cp, ddm(CP.SVRCOD, u16(svrcod)), ...params)

/** Replies to EXCSQLIMM on correlation id `id`: RDBUPDRM (if updated), then the SQLCARD. */
export function excsqlimmReplies(id: number, card: Buffer, updated = true): Buffer[] {
  const out: Buffer[] = []
  if (updated) {
    out.push(
      dss(rm(CP.RDBUPDRM, 0), { type: 2, correlationId: id, chained: true, sameCorrelator: true }),
    )
  }
  out.push(dss(card, { type: 3, correlationId: id, chained: true }))
  return out
}

/** Replies to RDBCMM or RDBRLLBCK on correlation id `id`. `last` ends the chain. */
export function enduowReplies(id: number, disposition = 1, last = true): Buffer[] {
  return [
    dss(rm(CP.ENDUOWRM, 4, ddm(CP.UOWDSP, Buffer.from([disposition]))), {
      type: 2,
      correlationId: id,
      chained: true,
      sameCorrelator: true,
    }),
    dss(nullSqlcard(), { type: 3, correlationId: id, chained: !last }),
  ]
}

/** Mark the last DSS of a reply chain as unchained. */
export function endChain(frames: Buffer[]): Buffer[] {
  const last = Buffer.from(frames.at(-1)!)
  last[3] = last[3]! & ~0x50
  return [...frames.slice(0, -1), last]
}
