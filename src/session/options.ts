import { inspect } from 'node:util'
import type { TraceOption } from '../trace'
import type { TlsOptions } from '../transport'
import { checkTypeOptions } from '../types'
import type { TypeOptions } from '../types'
import { DEFAULT_PACKAGES, checkIsolation } from './sections'
import type { IsolationLevel } from './sections'

/** How credentials are sent. */
export type SecurityMechanism =
  /** Encrypted on plain TCP, clear text inside TLS; follows the server if it asks for the other. */
  | 'auto'
  /** User id and password in clear text (DDM USRIDPWD, 3). Use with TLS. */
  | 'USRIDPWD'
  /** User id and password encrypted with a Diffie-Hellman key (DDM EUSRIDPWD, 9). */
  | 'EUSRIDPWD'

/** Cipher for EUSRIDPWD. */
export type EncryptionAlgorithm =
  /** AES, then DES if the server refuses it. */
  | 'auto'
  /** 256-bit AES with a 512-bit Diffie-Hellman key (ENCALG 2), as IBM's drivers send for `encryptionAlgorithm=2`. */
  | 'AES'
  /** 56-bit DES with a 256-bit Diffie-Hellman key (ENCALG 1): weak, for servers without AES. */
  | 'DES'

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
  /** Cipher for encrypted credentials (EUSRIDPWD). Default `auto`. */
  encryptionAlgorithm?: EncryptionAlgorithm
  /** Milliseconds for the TCP and TLS connect, and again for the handshake. 0 waits forever. Default 30000. */
  connectTimeout?: number
  /** Abort the connect attempt. */
  signal?: AbortSignal
  /** TCP keepalive: `false` turns it off, a number sets the delay in ms. Default 60000. */
  keepAlive?: boolean | number
  /** Name the server shows for this client (EXTNAM), e.g. in `LIST APPLICATIONS`. Default `better-db2`. */
  applicationName?: string
  /** Protocol trace; see DEVELOPMENT.md#protocol-tracing. Unset follows `BETTER_DB2_TRACE`. */
  trace?: TraceOption
  /** Commit after every statement. Default true. */
  autocommit?: boolean
  /** Isolation level: UR, CS, RS or RR. Default CS. */
  isolation?: IsolationLevel
  /** Default schema for unqualified names (`SET SCHEMA`), exactly as stored (case-sensitive). */
  currentSchema?: string
  /** Schemas searched for unqualified functions, types and procedures (`SET PATH`), in order. */
  currentPath?: readonly string[]
  /** Client information the server shows in monitoring (`MON_GET_CONNECTION`). */
  clientInfo?: ClientInfo
  /**
   * How column values map to JavaScript for every query on this connection
   * (BIGINT, DECIMAL/DECFLOAT, dates). A query's own `types` win field by field.
   */
  types?: Partial<TypeOptions>
  /**
   * Replace the message of a Db2SqlError with the server's message text
   * (SYSPROC.SQLERRM, one extra round trip per error), as the Db2 CLP
   * shows it. Default false: a message built from the SQLCODE and tokens.
   */
  serverMessages?: boolean
  /**
   * Collection (schema) of the dynamic SQL packages `SYSSHxyy`, exactly as
   * stored. Default `NULLID`. Db2 for z/OS and IBM i sites often bind them
   * into their own collection; CLI keyword `CURRENTPACKAGESET`.
   */
  packageCollection?: string
  /**
   * Use the large packages `SYSLHxyy` (385 sections each) instead of
   * `SYSSHxyy` (65). Default: large on Db2 for z/OS, as IBM's JDBC driver
   * does there, small elsewhere. Set false on a z/OS site that bound only
   * the small ones (SQLCODE -805 for `SYSLH200`).
   */
  largePackages?: boolean
}

/**
 * Client information (`SET CLIENT ...`), shown in `MON_GET_CONNECTION` and
 * the `CURRENT CLIENT_*` special registers. The server keeps up to 255 bytes
 * of each and cuts longer values.
 */
export interface ClientInfo {
  /** CLIENT_USERID: the end user, when the connection's user is a shared one. */
  user?: string
  /** CLIENT_WRKSTNNAME: the client machine. */
  workstation?: string
  /** CLIENT_APPLNAME: the application. Not the same as `applicationName` (EXTNAM). */
  application?: string
}

type OptionalSettings = 'currentSchema' | 'currentPath' | 'clientInfo' | 'largePackages'

/**
 * Options with defaults filled in. Logging it (`util.inspect`, `JSON.stringify`,
 * `toString`) shows no password or TLS key material.
 */
export interface NormalizedOptions extends Required<
  Omit<ConnectOptions, 'signal' | 'trace' | 'ssl' | OptionalSettings>
> {
  ssl: false | TlsOptions
  signal: AbortSignal | undefined
  trace: TraceOption | undefined
  currentSchema: string | undefined
  currentPath: readonly string[] | undefined
  clientInfo: ClientInfo | undefined
  largePackages: boolean | undefined
}

export const DEFAULT_PORT = 50000
export const DEFAULT_CONNECT_TIMEOUT = 30_000
export const DEFAULT_APPLICATION_NAME = 'better-db2'
const MECHANISMS: readonly SecurityMechanism[] = ['auto', 'USRIDPWD', 'EUSRIDPWD']
const ALGORITHMS: readonly EncryptionAlgorithm[] = ['auto', 'AES', 'DES']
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
  const ssl = options.ssl === true ? {} : options.ssl || false
  if (ssl !== false && typeof ssl !== 'object')
    throw new TypeError('ssl must be a boolean or TLS options')
  const applicationName = options.applicationName ?? DEFAULT_APPLICATION_NAME
  if (typeof applicationName !== 'string') throw new TypeError('applicationName must be a string')
  const out = {
    ...sessionSettings(options),
    host,
    port,
    database,
    user,
    ssl,
    ...security(options),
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

function security(
  options: ConnectOptions,
): Pick<NormalizedOptions, 'securityMechanism' | 'encryptionAlgorithm'> {
  const securityMechanism = options.securityMechanism ?? 'auto'
  if (!MECHANISMS.includes(securityMechanism)) {
    throw new RangeError(`securityMechanism must be one of ${MECHANISMS.join(', ')}`)
  }
  const encryptionAlgorithm = options.encryptionAlgorithm ?? 'auto'
  if (!ALGORITHMS.includes(encryptionAlgorithm)) {
    throw new RangeError(`encryptionAlgorithm must be one of ${ALGORITHMS.join(', ')}`)
  }
  if (securityMechanism === 'USRIDPWD' && encryptionAlgorithm !== 'auto') {
    throw new RangeError('encryptionAlgorithm needs securityMechanism EUSRIDPWD or auto')
  }
  return { securityMechanism, encryptionAlgorithm }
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

/** Transaction settings and special registers, checked. */
function sessionSettings(options: ConnectOptions) {
  const autocommit = options.autocommit ?? true
  if (typeof autocommit !== 'boolean') throw new TypeError('autocommit must be a boolean')
  const serverMessages = options.serverMessages ?? false
  if (typeof serverMessages !== 'boolean') throw new TypeError('serverMessages must be a boolean')
  return {
    autocommit,
    serverMessages,
    isolation: checkIsolation(options.isolation ?? 'CS'),
    currentSchema: checkSchema(options.currentSchema),
    currentPath: checkPath(options.currentPath),
    clientInfo: checkClientInfo(options.clientInfo),
    types: checkTypeOptions(options.types),
    packageCollection: checkCollection(options.packageCollection),
    largePackages: checkLargePackages(options.largePackages),
  }
}

function checkLargePackages(value: unknown): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean')
    throw new TypeError('largePackages must be a boolean')
  return value
}

/** PKGNAMCSN in its fixed form holds an 18-byte collection name. */
function checkCollection(collection: unknown): string {
  if (collection === undefined) return DEFAULT_PACKAGES.collection
  if (typeof collection !== 'string' || collection.trim() === '')
    throw new TypeError('packageCollection must be a non-empty string')
  if (collection.length > MAX_NAME)
    throw new RangeError(`packageCollection is longer than ${MAX_NAME} characters`)
  return collection
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new TypeError(`${name} must be a string`)
  return value
}

function checkSchema(schema: unknown): string | undefined {
  if (schema === undefined) return undefined
  if (typeof schema !== 'string' || schema === '')
    throw new TypeError('currentSchema must be a non-empty string')
  return schema
}

function checkPath(path: unknown): readonly string[] | undefined {
  if (path === undefined) return undefined
  if (
    !Array.isArray(path) ||
    path.length === 0 ||
    path.some((p) => typeof p !== 'string' || p === '')
  ) {
    throw new TypeError('currentPath must be a non-empty array of schema names')
  }
  return [...(path as string[])]
}

function checkClientInfo(info: unknown): ClientInfo | undefined {
  if (info === undefined) return undefined
  if (info === null || typeof info !== 'object') throw new TypeError('clientInfo must be an object')
  const { user, workstation, application } = info as ClientInfo
  return {
    user: optionalString(user, 'clientInfo.user'),
    workstation: optionalString(workstation, 'clientInfo.workstation'),
    application: optionalString(application, 'clientInfo.application'),
  }
}
