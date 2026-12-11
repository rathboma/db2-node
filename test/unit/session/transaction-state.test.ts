import { describe, expect, it } from 'vitest'
import { CP } from '../../../src/protocol/ddm'
import { ReplyCollector, decodeDssFrames } from '../../../src/protocol/dss'
import { TransactionState } from '../../../src/session'
import { ddm, dss } from '../../helpers/ddm-build'
import { enduowReplies, excsqlimmReplies, nullSqlcard } from '../../helpers/sql-replies'

/** A complete collector holding `frames` for correlation ids `ids`. */
function collect(ids: number[], frames: Buffer[]): ReplyCollector {
  const collector = new ReplyCollector(ids)
  for (const d of decodeDssFrames(Buffer.concat(frames))) collector.add(d)
  return collector
}

describe('TransactionState', () => {
  it('starts with autocommit on, SQL commits allowed and nothing pending', () => {
    const t = new TransactionState()
    expect(t).toMatchObject({ autocommit: true, sqlCommitAllowed: true })
    expect(t.uncommittedUpdates).toBe(false)
    expect(t.endedUnitsOfWork).toBe(0)
  })

  it('sets on RDBUPDRM and clears on a later ENDUOWRM in the same chain', () => {
    const t = new TransactionState()
    t.observe(collect([1, 2], [...excsqlimmReplies(1, nullSqlcard()), ...enduowReplies(2)]))
    expect(t.uncommittedUpdates).toBe(false)
    expect(t.endedUnitsOfWork).toBe(1)
    t.observe(collect([3], excsqlimmReplies(3, nullSqlcard()).map(last)))
    expect(t.uncommittedUpdates).toBe(true)
    // A later statement in the same unit of work gets no RDBUPDRM: still pending.
    t.observe(collect([4], excsqlimmReplies(4, nullSqlcard(), false).map(last)))
    expect(t.uncommittedUpdates).toBe(true)
    t.observe(collect([5], enduowReplies(5, 2)))
    expect(t.uncommittedUpdates).toBe(false)
    expect(t.endedUnitsOfWork).toBe(2)
  })

  it('treats ABNUOWRM (server rollback) as the end of the unit of work', () => {
    const t = new TransactionState()
    t.observe(collect([1], excsqlimmReplies(1, nullSqlcard()).map(last)))
    const abnuowrm = ddm(CP.ABNUOWRM, ddm(CP.SVRCOD, Buffer.from([0, 8])))
    t.observe(collect([2], [dss(abnuowrm, { type: 2, correlationId: 2 })]))
    expect(t.uncommittedUpdates).toBe(false)
    expect(t.endedUnitsOfWork).toBe(1)
  })

  it('ignores reply data objects', () => {
    const t = new TransactionState()
    t.observe(collect([1], excsqlimmReplies(1, nullSqlcard(), false).map(last)))
    expect(t.uncommittedUpdates).toBe(false)
  })
})

/** Unchain a frame if it is the last of its chain (keeps the collector's view simple). */
function last(frame: Buffer, i: number, all: Buffer[]): Buffer {
  if (i !== all.length - 1) return frame
  const copy = Buffer.from(frame)
  copy[3] = copy[3]! & ~0x50
  return copy
}
