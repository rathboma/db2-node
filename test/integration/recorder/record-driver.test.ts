import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connect, typed } from '../../../src'
import { FIXTURES_DIR, formatHexFixture } from '../../helpers/hex-fixtures'
import { getDb2Server, hasDb2Server } from '../harness/server'
import { rawQuery } from '../helpers/raw-query'
import type { RawOptions } from '../helpers/raw-query'
import { startRecordingProxy } from './recording-proxy'
import type { RecordingProxy } from './recording-proxy'

/**
 * Records this driver's own traffic for the data type unit tests, into
 * test/fixtures/recorded/driver-*.hex: what Db2 sends to a non-IBM client
 * (IBM's CLP gets IBM-private SQLDA extensions). Needs a seeded server.
 * Runs with `pnpm fixtures:record`.
 */

interface DriverScenario {
  name: string
  description: string
  sql: string
  params?: unknown[]
  options?: RawOptions
}

const many = Array.from({ length: 50 }, (_, i) => `(${i})`).join(', ')

export const DRIVER_SCENARIOS: DriverScenario[] = [
  {
    name: 'driver-all-types',
    description: 'Every seed column type, nullable: extended SQLDARD, QRYDSC, rows and EXTDTA.',
    sql: 'SELECT * FROM DB2NODE.ALL_TYPES ORDER BY ID',
  },
  {
    name: 'driver-all-types-nn',
    description: 'Every seed column type, NOT NULL.',
    sql: 'SELECT * FROM DB2NODE.ALL_TYPES_NN ORDER BY ID',
  },
  {
    name: 'driver-split-rows',
    description: '150 rows in 512-byte query blocks, so rows span blocks.',
    sql: `SELECT ID, C_VARCHAR, C_TIMESTAMP12, N FROM DB2NODE.ALL_TYPES, (VALUES ${many}) AS T(N) ORDER BY N, ID`,
    options: { blockSize: 512 },
  },
  {
    name: 'driver-wide',
    description: '100 columns: the QRYDSC needs a continuation (CPT) triplet.',
    sql: `SELECT ${Array.from({ length: 100 }, (_, i) => `${i} AS C${i}`).join(', ')} FROM SYSIBM.SYSDUMMY1`,
  },
  {
    name: 'driver-parameters',
    description: 'Parameters of each type in SQLDTA, and a LOB in EXTDTA, echoed back.',
    sql:
      'SELECT CAST(? AS INTEGER), CAST(? AS VARCHAR(40)), CAST(? AS DECIMAL(15, 3)), ' +
      'CAST(? AS DECFLOAT(34)), CAST(? AS TIMESTAMP(12)), CAST(? AS VARBINARY(8)), ' +
      'CAST(? AS DOUBLE), CAST(? AS CLOB(1K)) FROM SYSIBM.SYSDUMMY1',
    params: [
      -42,
      'naïve ☃',
      typed('DECIMAL', '-12345.678', { precision: 15, scale: 3 }),
      typed('DECFLOAT', '-1.5E-100'),
      '2024-02-29 13:45:30.123456789012',
      Buffer.from('00ff', 'hex'),
      0.1,
      typed('CLOB', 'lob ☃'),
    ],
  },
]

const recording = process.env.DB2_RECORD_FIXTURES === '1'

describe.runIf(recording && hasDb2Server('default'))('record driver fixtures', () => {
  let proxy: RecordingProxy
  beforeAll(async () => {
    const s = getDb2Server()
    proxy = await startRecordingProxy({ target: { host: s.host, port: s.port } })
    mkdirSync(path.join(FIXTURES_DIR, 'recorded'), { recursive: true })
  })
  afterAll(async () => {
    await proxy?.close()
  })

  it.each(DRIVER_SCENARIOS)('$name', async (scenario) => {
    const s = getDb2Server()
    await proxy.takeConversations(0)
    const conn = await connect({
      host: '127.0.0.1',
      port: proxy.port,
      database: s.database,
      user: s.user,
      password: s.password,
      trace: false,
    })
    await rawQuery(conn, scenario.sql, scenario.params, scenario.options)
    await conn.close()
    const conversations = await proxy.takeConversations()
    expect(conversations).toHaveLength(1)
    const header = [
      'Recorded by test/integration/recorder/record-driver.test.ts (pnpm fixtures:record). Do not edit.',
      `Scenario: ${scenario.name}. ${scenario.description}`,
      `Client: better-db2. Server: Db2 LUW ${conn.server.productId}.`,
      'Credentials are masked with * bytes.',
    ].join('\n')
    writeFileSync(
      path.join(FIXTURES_DIR, 'recorded', `${scenario.name}.hex`),
      formatHexFixture(conversations[0]!, header),
    )
  })
})
