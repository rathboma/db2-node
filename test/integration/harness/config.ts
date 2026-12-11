import { readFileSync } from 'node:fs'

/**
 * Settings for the integration test harness, read from the environment.
 *
 *   DB2_TEST_URL          use an existing server for the default profile
 *   DB2_TEST_URL_ENCRYPT  use an existing server for the encrypt profile
 *   DB2_TEST_PROFILES     profiles to start, comma separated (default: "default")
 *   DB2_TEST_IMAGE        Db2 image (default: DEFAULT_IMAGE)
 *   DB2_RECORD_FIXTURES   set to 1 to let the fixture recorder run
 *
 * URL form: db2://user:password@host:port/DATABASE[?tlsPort=50001&tlsCa=/path/ca.pem]
 * (`servername` sets the TLS name to check, default localhost).
 */

// CI reads this line with sed (.github/workflows/ci.yml): keep it on one line.
export const DEFAULT_IMAGE = 'icr.io/db2_community/db2:11.5.9.0'

/** Ports inside the container. */
export const DB2_PORT = 50000
export const DB2_TLS_PORT = 50001

export const TEST_DATABASE = 'TESTDB'
export const TEST_USER = 'db2inst1'
// Not a secret: the throwaway container's instance owner password.
export const TEST_PASSWORD = 'db2node-Test1'

/**
 * `default`: AUTHENTICATION=SERVER, plain listener plus a TLS listener.
 * `encrypt`: AUTHENTICATION=SERVER_ENCRYPT, same listeners, so plain
 * USRIDPWD is refused and the client must encrypt credentials.
 */
export type Db2Profile = 'default' | 'encrypt'
export const PROFILES: readonly Db2Profile[] = ['default', 'encrypt']

export const PROFILE_AUTHENTICATION: Record<Db2Profile, string> = {
  default: 'SERVER',
  encrypt: 'SERVER_ENCRYPT',
}

/** Connection details for one test server. Plain data: crosses to test workers. */
export interface Db2TestServer {
  profile: Db2Profile
  host: string
  port: number
  database: string
  user: string
  password: string
  /** TLS listener, when the server has one. `ca` is the PEM to trust. */
  tls?: { port: number; ca?: string; servername: string }
  /** Set when the harness started the container, so tests can run CLP in it. */
  containerId?: string
}

export function urlVariable(profile: Db2Profile): string {
  return profile === 'default' ? 'DB2_TEST_URL' : `DB2_TEST_URL_${profile.toUpperCase()}`
}

export function requestedProfiles(env: NodeJS.ProcessEnv = process.env): Db2Profile[] {
  const raw = env.DB2_TEST_PROFILES ?? 'default'
  const names = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const name of names) {
    if (!PROFILES.includes(name as Db2Profile)) {
      throw new Error(
        `DB2_TEST_PROFILES: unknown profile "${name}" (known: ${PROFILES.join(', ')})`,
      )
    }
  }
  return [...new Set(names as Db2Profile[])]
}

/** Parse a DB2_TEST_URL value. */
export function parseTestUrl(value: string, profile: Db2Profile): Db2TestServer {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${urlVariable(profile)} is not a URL (expected db2://user:pass@host:port/DB)`)
  }
  if (url.protocol !== 'db2:') {
    throw new Error(`${urlVariable(profile)} must start with db2://`)
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''))
  if (!url.hostname || !url.username || !database) {
    throw new Error(`${urlVariable(profile)} needs a user, host and database`)
  }
  const server: Db2TestServer = {
    profile,
    host: url.hostname.replace(/^\[(.*)\]$/, '$1'),
    port: url.port ? Number(url.port) : DB2_PORT, // URL already validated it
    database,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  }
  const tlsPort = url.searchParams.get('tlsPort')
  if (tlsPort) {
    const caFile = url.searchParams.get('tlsCa')
    if (!/^\d+$/.test(tlsPort) || Number(tlsPort) < 1 || Number(tlsPort) > 65535) {
      throw new Error(`${urlVariable(profile)}: tlsPort must be a port number`)
    }
    server.tls = {
      port: Number(tlsPort),
      servername: url.searchParams.get('servername') ?? 'localhost',
      ...(caFile ? { ca: readFileSync(caFile, 'utf8') } : {}),
    }
  }
  return server
}
