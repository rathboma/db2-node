import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FIXTURES_DIR, formatHexFixture } from '../../helpers/hex-fixtures'
import { execAsInstanceOwner } from '../harness/clp'
import { HOST_ALIAS } from '../harness/db2-container'
import { getDb2Server } from '../harness/server'
import { startRecordingProxy } from './recording-proxy'
import type { RecordingProxy } from './recording-proxy'
import { SCENARIOS } from './scenarios'
import type { Scenario } from './scenarios'

/**
 * Records wire fixtures into test/fixtures/recorded/. Runs only with
 * `pnpm fixtures:record` (DB2_RECORD_FIXTURES=1) against a harness container.
 */

const OUT_DIR = path.join(FIXTURES_DIR, 'recorded')
const NODE = 'DB2NPRX'
const ALIAS = 'RECORDDB'
const server = getDb2Server()

const recording = process.env.DB2_RECORD_FIXTURES === '1'

describe.runIf(recording && server.containerId)('record fixtures', () => {
  let proxy: RecordingProxy
  let serverLevel = ''

  beforeAll(async () => {
    proxy = await startRecordingProxy({
      target: { host: server.host, port: server.port },
      // The container reaches the host through the Docker bridge, not loopback.
      listenHost: '0.0.0.0',
    })
    const setup = await execAsInstanceOwner(
      server,
      [
        `db2 uncatalog db ${ALIAS} > /dev/null`,
        `db2 uncatalog node ${NODE} > /dev/null`,
        `db2 catalog tcpip node ${NODE} remote ${HOST_ALIAS} server ${proxy.port} || exit 1`,
        `db2 catalog db ${server.database} as ${ALIAS} at node ${NODE} authentication server || exit 1`,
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
    proxy.takeConversations()
    const run = await execAsInstanceOwner(server, clpScript(scenario))
    const conversations = proxy.takeConversations()
    expect(conversations.length, `no traffic recorded:\n${run.output}`).toBeGreaterThan(0)

    const header = [
      `Recorded by test/integration/recorder (pnpm fixtures:record). Do not edit.`,
      `Scenario: ${scenario.name}. ${scenario.description}`,
      `Client: IBM Db2 CLP. Server: Db2 LUW ${serverLevel}.`,
      `Credentials are masked with * bytes.`,
    ].join('\n')
    const chunks = conversations.flat()
    writeFileSync(path.join(OUT_DIR, `${scenario.name}.hex`), formatHexFixture(chunks, header))
  })
})

function clpScript(scenario: Scenario): string {
  const password = scenario.badPassword ? 'wrong-password' : server.password
  const lines = [`db2 connect to ${ALIAS} user ${server.user} using '${password}'`]
  for (const command of scenario.commands) {
    lines.push(`db2 '${command.replace(/'/g, `'\\''`)}'`)
  }
  lines.push('db2 terminate')
  return lines.join('\n')
}
