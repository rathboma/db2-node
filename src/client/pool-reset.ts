import type { ClientInfo, IsolationLevel, Session, SessionRegisters } from '../session'
import { commit, rollback, setSpecialRegisters } from '../statement'
import type { SpecialRegisters } from '../statement'

/** How a pooled connection looked when it was opened, to put it back that way. */
export interface Baseline {
  autocommit: boolean
  isolation: IsolationLevel
  registers: SessionRegisters
}

export function baselineOf(session: Session): Baseline {
  const r = session.registers
  return {
    autocommit: session.autocommit,
    isolation: session.isolation,
    registers: {
      schema: r.schema,
      path: r.path && [...r.path],
      clientInfo: r.clientInfo && { ...r.clientInfo },
    },
  }
}

const isOpen = (session: Session) => session.state !== 'closed' && session.state !== 'failed'

/**
 * Make a released session safe for the next caller: wait for its requests
 * (cancelling the one in flight; at most `timeout` ms, then drop it), close
 * the prepared statements and
 * cursors it left open, roll back any open unit of work
 * (reads hold locks too), and put autocommit, isolation and the special
 * registers the driver set back to the baseline. Resolves false when the
 * session should be dropped instead: it is closed, a transaction() still
 * runs on it, a register has no baseline value to go back to, or the reset
 * failed or took too long.
 */
export async function resetSession(
  session: Session,
  baseline: Baseline,
  transactionRunning: () => boolean,
  timeout: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeout)
  })
  try {
    const reset = (async () => {
      // Whatever the old holder left running is not wanted any more.
      session.cancel()
      await session.whenIdle()
      if (!isOpen(session) || transactionRunning()) return false
      // Statements and cursors the caller left open would keep their sections.
      for (const resource of [...session.openStatements]) await resource.close({ force: true })
      if (session.sections.inUse > 0) return false
      if (!session.autocommit || session.transaction.uncommittedUpdates) await rollback(session)
      session.autocommit = baseline.autocommit
      session.isolation = baseline.isolation
      const restore = registersToRestore(session.registers, baseline.registers)
      if (restore === undefined) return false
      await setSpecialRegisters(session, restore)
      return isOpen(session)
    })().catch(() => false)
    const outcome = await Promise.race([reset, expired])
    if (outcome === 'timeout') {
      session.destroy()
      return false
    }
    return outcome
  } finally {
    clearTimeout(timer)
  }
}

/**
 * A cheap round trip that proves the session still works: commit, with
 * nothing to commit. A session that does not answer within `timeout` ms is
 * destroyed rather than interrupted: it is not worth keeping.
 */
export async function validateSession(session: Session, timeout: number): Promise<boolean> {
  if (!isOpen(session)) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeout)
  })
  try {
    const ok = await Promise.race([
      commit(session).then(
        () => true,
        () => false,
      ),
      expired,
    ])
    if (!ok) session.destroy()
    return ok
  } finally {
    clearTimeout(timer)
  }
}

const CLIENT_FIELDS: ReadonlyArray<keyof ClientInfo> = ['user', 'workstation', 'application']

/**
 * The SET statements that bring `now` back to `base`, or undefined when that
 * is not possible: a schema or path set where the baseline had none (the
 * server default is not known). Client info goes back to its baseline value
 * or to '' (the server default).
 */
function registersToRestore(
  now: SessionRegisters,
  base: SessionRegisters,
): SpecialRegisters | undefined {
  const out: SpecialRegisters = {}
  if (now.schema !== base.schema) {
    if (base.schema === undefined) return undefined
    out.schema = base.schema
  }
  if (now.path?.join('\0') !== base.path?.join('\0')) {
    if (base.path === undefined) return undefined
    out.path = base.path
  }
  const info: ClientInfo = {}
  for (const field of CLIENT_FIELDS) {
    const value = now.clientInfo?.[field]
    const want = base.clientInfo?.[field]
    if ((value ?? '') !== (want ?? '')) info[field] = want ?? ''
  }
  if (Object.keys(info).length > 0) out.clientInfo = info
  return out
}
