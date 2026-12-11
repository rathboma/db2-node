import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FIXTURES_DIR, formatHexFixture } from '../../helpers/hex-fixtures'
import { execAsInstanceOwner } from '../harness/clp'
import { HOST_ALIAS } from '../harness/db2-container'
import { findDb2Server, getDb2Server } from '../harness/server'
import { startRecordingProxy } from './recording-proxy'
import type { RecordingProxy } from './recording-proxy'
import { SCENARIOS } from './scenarios'
import type { Scenario } from './scenarios'

/**
 * Records wire fixtures into test/fixtures/recorded/. Runs only with
 * `pnpm fixtures:record` (or DB2_RECORD_FIXTURES=1) against a harness container.
 */

const OUT_DIR = path.join(FIXTURES_DIR, 'recorded')
const NODE = 'DB2NPRX'
const ALIAS = 'RECORDDB'
const recording = process.env.DB2_RECORD_FIXTURES === '1'

// Asked to record but unable to: fail loudly rather than write nothing.
if (recording && !findDb2Server()?.containerId) {
  throw new Error(
    'DB2_RECORD_FIXTURES=1 needs a default-profile container started by the harness ' +
      '(unset DB2_TEST_URL and include "default" in DB2_TEST_PROFILES)',
  )
}

describe.runIf(recording)('record fixtures', () => {
  const server = () => getDb2Server()
  let proxy: RecordingProxy
  let serverLevel = ''

  beforeAll(async () => {
    proxy = await startRecordingProxy({
      target: { host: server().host, port: server().port },
      // The container reaches the host through the Docker bridge, not loopback.
      listenHost: '0.0.0.0',
    })
    const setup = await execAsInstanceOwner(
      server(),
      [
        `db2 uncatalog db ${ALIAS} > /dev/null`,
        `db2 uncatalog node ${NODE} > /dev/null`,
        `db2 catalog tcpip node ${NODE} remote ${HOST_ALIAS} server ${proxy.port} || exit 1`,
        `db2 catalog db ${server().database} as ${ALIAS} at node ${NODE} authentication server || exit 1`,
        'db2 terminate > /dev/null',
        'db2level | grep -o "SQL[0-9]*" | head -1',
      ].join('\n'),
    )
    expect(setup.exitCode, setup.output).toBe(0)
    serverLevel = setup.output.match(/SQL\d+/)?.[0] ?? 'unknown'
    mkdirSync(OUT_DIR, { recursive: true })
  })

  afterAll(async () => {
    await proxy?.close()
  })

  it.each(SCENARIOS)('$name', async (scenario) => {
    await proxy.takeConversations(0)
    const run = await execAsInstanceOwner(server(), clpScript(scenario))
    const conversations = await proxy.takeConversations()
    // One connection per fixture: replaying several as one stream would be wrong.
    expect(conversations.length, `expected one connection:\n${run.output}`).toBe(1)

    const header = [
      `Recorded by test/integration/recorder (pnpm fixtures:record). Do not edit.`,
      `Scenario: ${scenario.name}. ${scenario.description}`,
      `Client: IBM Db2 CLP. Server: Db2 LUW ${serverLevel}.`,
      `Credentials are masked with * bytes.`,
    ].join('\n')
    const chunks = conversations[0]!
    writeFileSync(path.join(OUT_DIR, `${scenario.name}.hex`), formatHexFixture(chunks, header))
  })
})

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

function clpScript(scenario: Scenario): string {
  const { user, password } = getDb2Server()
  const pw = scenario.badPassword ? 'wrong-password' : password
  const lines = [`db2 connect to ${ALIAS} user ${shellQuote(user)} using ${shellQuote(pw)}`]
  for (const command of scenario.commands) lines.push(`db2 ${shellQuote(command)}`)
  lines.push('db2 terminate')
  return lines.join('\n')
}
