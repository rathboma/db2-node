import type { TestProject } from 'vitest/node'
import { parseTestUrl, requestedProfiles, urlVariable } from './config'
import type { Db2Profile, Db2TestServer } from './config'
import { startDb2Container } from './db2-container'
import type { StartedDb2 } from './db2-container'
import { applySeed } from '../seed/apply'

declare module 'vitest' {
  export interface ProvidedContext {
    /** Servers by profile; a profile that was not requested is absent. */
    db2Servers: Partial<Record<Db2Profile, Db2TestServer>>
  }
}

/**
 * Vitest globalSetup: start one Db2 container per requested profile, shared
 * by every integration suite, or use DB2_TEST_URL(_<PROFILE>) servers instead.
 * Containers the harness starts are seeded; servers from a URL are not touched.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const started: StartedDb2[] = []
  const stopAll = async () => {
    await Promise.allSettled(started.map((s) => s.container.stop()))
  }

  const servers: Partial<Record<Db2Profile, Db2TestServer>> = {}
  const results = await Promise.allSettled(
    requestedProfiles().map(async (profile) => {
      const url = process.env[urlVariable(profile)]
      if (url) {
        servers[profile] = parseTestUrl(url, profile)
        log(`${profile}: using ${urlVariable(profile)}, no container started`)
        return
      }
      const t0 = Date.now()
      const db2 = await startDb2Container(profile)
      started.push(db2)
      await applySeed(db2.server)
      servers[profile] = db2.server
      log(`${profile}: Db2 ready at ${db2.server.host}:${db2.server.port} in ${seconds(t0)}`)
    }),
  )
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed.length > 0) {
    await stopAll()
    throw failed.length === 1
      ? failed[0]!.reason
      : new AggregateError(
          failed.map((f) => f.reason),
          'several Db2 profiles failed to start',
        )
  }

  project.provide('db2Servers', servers)
  return stopAll
}

const seconds = (t0: number) => `${Math.round((Date.now() - t0) / 1000)}s`
const log = (msg: string) => console.log(`[better-db2 harness] ${msg}`)
