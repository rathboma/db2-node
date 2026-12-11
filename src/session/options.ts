import { inspect } from 'node:util'
import type { TraceOption } from '../trace'
import type { TlsOptions } from '../transport'

/** How credentials are sent. */
export type SecurityMechanism =
  /** Encrypted on plain TCP, clear text inside TLS; follows the server if it asks for the other. */
  | 'auto'
  /** User id and password in clear text (DDM USRIDPWD, 3). Use with TLS. */
  | 'USRIDPWD'
  /** User id and password encrypted with a Diffie-Hellman key (DDM EUSRIDPWD, 9). */
  | 'EUSRIDPWD'

/** Options for opening a connection. */
export interface ConnectOptions {
  host: string
  /** Default 50000. */
  port?: number
  /** Database name (RDBNAM). */
  database: string
  user: string
  password: string
  /** `true` or TLS settings to connect with TLS. Default plain TCP. */
  ssl?: boolean | TlsOptions
  /** Default `auto`. */
  securityMechanism?: SecurityMechanism
  /** Milliseconds for the TCP and TLS connect, and again for the handshake. 0 waits forever. Default 30000. */
  connectTimeout?: number
  /** Abort the connect attempt. */
  signal?: AbortSignal
  /** TCP keepalive: `false` turns it off, a number sets the delay in ms. Default 60000. */
  keepAlive?: boolean | number
  /** Name the server shows for this client (EXTNAM), e.g. in `LIST APPLICATIONS`. Default `db2-node`. */
  applicationName?: string
  /** Protocol trace; see README. Unset follows `DB2_NODE_TRACE`. */
  trace?: TraceOption
}

/**
 * Options with defaults filled in. Logging it (`util.inspect`, `JSON.stringify`,
 * `toString`) shows no password or TLS key material.
 */
export interface NormalizedOptions extends Required<
  Omit<ConnectOptions, 'signal' | 'trace' | 'ssl'>
> {
  ssl: false | TlsOptions
  signal: AbortSignal | undefined
  trace: TraceOption | undefined
}

export const DEFAULT_PORT = 50000
export const DEFAULT_CONNECT_TIMEOUT = 30_000
export const DEFAULT_APPLICATION_NAME = 'db2-node'
const MECHANISMS: readonly SecurityMechanism[] = ['auto', 'USRIDPWD', 'EUSRIDPWD']
/**
 * DDM: RDBNAM may be up to 255 bytes from SQLAM 8, but PKGNAMCSN in its fixed
 * form (all the driver sends) holds 18. Db2 LUW names are at most 8 characters.
 */
const MAX_NAME = 18

/** Check options and fill in defaults. Throws TypeError or RangeError for bad options. */
export function normalizeOptions(options: ConnectOptions): NormalizedOptions {
  if (options === null || typeof options !== 'object')
    throw new TypeError('options must be an object')
  const host = requireString(options.host, 'host')
  // Db2 database names are not case sensitive; the CLI sends them upper case.
  const database = requireString(options.database, 'database').toUpperCase()
  if (database.length > MAX_NAME)
    throw new RangeError(`database name is longer than ${MAX_NAME} characters`)
  const user = requireString(options.user, 'user')
  if (typeof options.password !== 'string') throw new TypeError('password must be a string')
  const port = options.port ?? DEFAULT_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new RangeError(`port ${port} is not 1-65535`)
  const connectTimeout = options.connectTimeout ?? DEFAULT_CONNECT_TIMEOUT
  if (!Number.isFinite(connectTimeout) || connectTimeout < 0) {
    throw new RangeError('connectTimeout must be a number of milliseconds, 0 or more')
  }
  const securityMechanism = options.securityMechanism ?? 'auto'
  if (!MECHANISMS.includes(securityMechanism)) {
    throw new RangeError(`securityMechanism must be one of ${MECHANISMS.join(', ')}`)
  }
  const ssl = options.ssl === true ? {} : options.ssl || false
  if (ssl !== false && typeof ssl !== 'object')
    throw new TypeError('ssl must be a boolean or TLS options')
  const applicationName = options.applicationName ?? DEFAULT_APPLICATION_NAME
  if (typeof applicationName !== 'string') throw new TypeError('applicationName must be a string')
  const out = {
    host,
    port,
    database,
    user,
    ssl,
    securityMechanism,
    connectTimeout,
    keepAlive: options.keepAlive ?? true,
    applicationName,
    signal: options.signal,
    trace: options.trace,
    password: options.password,
  } as NormalizedOptions
  const hidden = (value: unknown) => ({ value, enumerable: false })
  Object.defineProperties(out, {
    toString: hidden(() => describeOptions(out)),
    toJSON: hidden(() => redacted(out)),
    [inspect.custom]: hidden(() => redacted(out)),
  })
  return out
}

/** A copy that is safe to log: no password, and no TLS key, passphrase or client certificate. */
function redacted(o: NormalizedOptions): Record<string, unknown> {
  const { ssl, ...fields } = o
  const rest: Record<string, unknown> = { ...fields }
  delete rest.password
  if (ssl === false) return { ...rest, password: '***', ssl }
  const { key, passphrase, pfx, ...tls } = ssl as TlsOptions & { pfx?: unknown }
  const hide = (v: unknown) => (v === undefined ? undefined : '***')
  return {
    ...rest,
    password: '***',
    ssl: { ...tls, key: hide(key), passphrase: hide(passphrase), pfx: hide(pfx) },
  }
}

/** A one-line description for logs, without the password. */
export function describeOptions(
  o: Pick<NormalizedOptions, 'host' | 'port' | 'database' | 'user' | 'ssl'>,
): string {
  return `db2://${o.user}:***@${o.host}:${o.port}/${o.database}${o.ssl ? ' (TLS)' : ''}`
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new TypeError(`${name} must be a non-empty string`)
  return value.trim()
}
