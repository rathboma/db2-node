import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { GenericContainer, Wait } from 'testcontainers'
import type { StartedTestContainer } from 'testcontainers'
import {
  DB2_PORT,
  DB2_TLS_PORT,
  DEFAULT_IMAGE,
  PROFILE_AUTHENTICATION,
  TEST_DATABASE,
  TEST_PASSWORD,
  TEST_USER,
} from './config'
import type { Db2Profile, Db2TestServer } from './config'
import { waitForDrda } from './drda-probe'

/** Name of the Docker host as seen from inside the container. */
export const HOST_ALIAS = 'host.docker.internal'

const CONFIGURE_SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'container/configure-instance.sh',
)

/** Db2 needs minutes to create the instance and database on first start. */
const STARTUP_TIMEOUT_MS = 15 * 60_000

export interface StartedDb2 {
  server: Db2TestServer
  container: StartedTestContainer
}

/**
 * Start a Db2 Community Edition container for one profile and wait until
 * both the plain and TLS listeners answer an EXCSAT.
 */
export async function startDb2Container(
  profile: Db2Profile,
  image = process.env.DB2_TEST_IMAGE || DEFAULT_IMAGE,
): Promise<StartedDb2> {
  const container = await new GenericContainer(image)
    .withPrivilegedMode()
    .withEnvironment({
      LICENSE: 'accept',
      DB2INSTANCE: TEST_USER,
      DB2INST1_PASSWORD: TEST_PASSWORD,
      DBNAME: TEST_DATABASE,
      // Faster start: no log archiving, no memory auto-tuning, no extras.
      ARCHIVE_LOGS: 'false',
      AUTOCONFIG: 'false',
      SAMPLEDB: 'false',
      TEXT_SEARCH: 'false',
      PERSISTENT_HOME: 'false',
    })
    .withExposedPorts(DB2_PORT, DB2_TLS_PORT)
    // Lets CLP in the container reach the fixture recorder's proxy on the host.
    .withExtraHosts([{ host: HOST_ALIAS, ipAddress: 'host-gateway' }])
    .withCopyFilesToContainer([
      { source: CONFIGURE_SCRIPT, target: '/tmp/db2node/configure-instance.sh', mode: 0o755 },
    ])
    .withWaitStrategy(Wait.forLogMessage(/Setup has completed/))
    .withStartupTimeout(STARTUP_TIMEOUT_MS)
    .withLabels({ 'better-db2.profile': profile })
    .start()

  try {
    const ca = await configureInstance(container, profile)
    const server: Db2TestServer = {
      profile,
      host: container.getHost(),
      port: container.getMappedPort(DB2_PORT),
      database: TEST_DATABASE,
      user: TEST_USER,
      password: TEST_PASSWORD,
      tls: { port: container.getMappedPort(DB2_TLS_PORT), ca, servername: 'localhost' },
      containerId: container.getId(),
    }
    await waitForDrda(server)
    await waitForDrda(server, { tls: true })
    return { server, container }
  } catch (err) {
    await container.stop().catch(() => {})
    throw err
  }
}

/** Run configure-instance.sh as the instance owner and return the server CA PEM. */
async function configureInstance(
  container: StartedTestContainer,
  profile: Db2Profile,
): Promise<string> {
  const args = [String(DB2_TLS_PORT), PROFILE_AUTHENTICATION[profile], TEST_DATABASE]
  const result = await container.exec([
    'su',
    '-',
    TEST_USER,
    '-c',
    `bash /tmp/db2node/configure-instance.sh ${args.join(' ')}`,
  ])
  if (result.exitCode !== 0) {
    throw new Error(`configure-instance.sh failed (${result.exitCode}):\n${result.output}`)
  }
  // The instance home moves with PERSISTENT_HOME, so read it relative to ~.
  const pem = await container.exec(['su', '-', TEST_USER, '-c', 'cat ~/db2node-tls/server.arm'])
  if (pem.exitCode !== 0 || !pem.stdout.includes('BEGIN CERTIFICATE')) {
    throw new Error(`could not read the server certificate:\n${pem.output}`)
  }
  return pem.stdout
}
