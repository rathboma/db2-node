import type { ClientInfo, ConnectOptions } from './options'
import type { IsolationLevel } from './sections'

/**
 * Parse a Db2 CLI-style connection string, such as
 * `DATABASE=TESTDB;HOSTNAME=db.example.com;PORT=50000;UID=db2inst1;PWD=secret;SECURITY=SSL`.
 * Keywords are case-insensitive; a value in braces may hold `;` (`PWD={a;b}`).
 * Unknown keywords throw, so a typo does not silently change the connection.
 * `SSLServerCertificate` is returned as a path for the caller to read.
 */
export function parseConnectionString(text: string): ParsedConnectionString {
  if (typeof text !== 'string') throw new TypeError('connection string must be a string')
  const out: Target = {}
  const seen = new Set<string>()
  let previous = ''
  for (const [rawKey, value, at] of splitPairs(text)) {
    const key = rawKey.toUpperCase()
    const apply = KEYWORDS[key]
    // After PWD the "keyword" may be the tail of a password that held a ";".
    const name = previous === 'PWD' ? `at position ${at}` : rawKey
    if (!apply) throw new RangeError(`unknown connection string keyword ${name}`)
    if (seen.has(key)) throw new RangeError(`connection string keyword ${name} appears twice`)
    seen.add(key)
    apply(out, value)
    previous = key
  }
  if (out.tls) out.ssl = true
  delete out.tls
  return out as ParsedConnectionString
}

/** Connect options from a connection string, with a certificate file still to read. */
export type ParsedConnectionString = ConnectOptions & { sslServerCertificate?: string }

type Target = Partial<ParsedConnectionString> & { tls?: boolean }

const KEYWORDS: Record<string, (out: Target, value: string) => void> = {
  DATABASE: (o, v) => (o.database = v),
  DBALIAS: (o, v) => (o.database = v),
  HOSTNAME: (o, v) => (o.host = v),
  PORT: (o, v) => (o.port = parsePort(v)),
  SERVICENAME: (o, v) => (o.port = parsePort(v)),
  UID: (o, v) => (o.user = v),
  PWD: (o, v) => (o.password = v),
  PROTOCOL: (_, v) => {
    if (v.toUpperCase() !== 'TCPIP')
      throw new RangeError(`PROTOCOL=${v} is not supported; use TCPIP`)
  },
  SECURITY: (o, v) => {
    if (v.toUpperCase() !== 'SSL') throw new RangeError(`SECURITY=${v} is not supported; use SSL`)
    o.tls = true
  },
  SSLSERVERCERTIFICATE: (o, v) => {
    o.sslServerCertificate = v
    o.tls = true
  },
  AUTHENTICATION: (o, v) => Object.assign(o, parseAuthentication(v)),
  CONNECTTIMEOUT: (o, v) => (o.connectTimeout = parseSeconds(v, 'CONNECTTIMEOUT')),
  APPNAME: (o, v) => (o.applicationName = v),
  AUTOCOMMIT: (o, v) => (o.autocommit = parseFlag(v, 'AUTOCOMMIT')),
  TXNISOLATION: (o, v) => (o.isolation = parseIsolation(v)),
  CURRENTSCHEMA: (o, v) => (o.currentSchema = parseName(v, 'CURRENTSCHEMA')),
  CURRENTFUNCTIONPATH: (o, v) => (o.currentPath = parsePath(v)),
  CURRENTPACKAGESET: (o, v) => (o.packageCollection = parseName(v, 'CURRENTPACKAGESET')),
  CLIENTUSERID: (o, v) => (clientInfo(o).user = v),
  CLIENTWRKSTNNAME: (o, v) => (clientInfo(o).workstation = v),
  CLIENTAPPLNAME: (o, v) => (clientInfo(o).application = v),
}

function clientInfo(o: Target): ClientInfo {
  o.clientInfo ??= {}
  return o.clientInfo
}

function parseFlag(value: string, key: string): boolean {
  if (value === '1') return true
  if (value === '0') return false
  throw new RangeError(`${key}=${value} is not 0 or 1`)
}

/** CLI TXNISOLATION values: 1 UR, 2 CS, 4 RS, 8 RR. */
const ISOLATION_VALUES: Record<string, IsolationLevel> = {
  '1': 'UR',
  '2': 'CS',
  '4': 'RS',
  '8': 'RR',
}

function parseIsolation(value: string): IsolationLevel {
  const level = ISOLATION_VALUES[value]
  if (!level) throw new RangeError(`TXNISOLATION=${value} is not 1 (UR), 2 (CS), 4 (RS) or 8 (RR)`)
  return level
}

/**
 * A schema name as SQL reads it: upper case unless in double quotes
 * (`myschema` is MYSCHEMA, `"MySchema"` stays as written).
 */
function parseName(value: string, key: string): string {
  const name = value.trim()
  const quoted = /^"((?:[^"]|"")+)"$/.exec(name)
  if (quoted) return quoted[1]!.replace(/""/g, '"')
  if (name === '' || name.includes('"'))
    throw new RangeError(`${key}=${value} is not a schema name`)
  return name.toUpperCase()
}

/** `CURRENTFUNCTIONPATH=A,"b"` into schema names; commas inside quotes are not supported. */
function parsePath(value: string): string[] {
  return value.split(',').map((n) => parseName(n, 'CURRENTFUNCTIONPATH'))
}

function parseAuthentication(
  value: string,
): Pick<ConnectOptions, 'securityMechanism' | 'encryptionAlgorithm'> {
  switch (value.toUpperCase()) {
    case 'SERVER':
      return { securityMechanism: 'USRIDPWD', encryptionAlgorithm: undefined }
    case 'SERVER_ENCRYPT':
      return { securityMechanism: 'EUSRIDPWD', encryptionAlgorithm: undefined }
    case 'SERVER_ENCRYPT_AES':
      return { securityMechanism: 'EUSRIDPWD', encryptionAlgorithm: 'AES' }
    default:
      throw new RangeError(
        `AUTHENTICATION=${value} is not supported; use SERVER, SERVER_ENCRYPT or SERVER_ENCRYPT_AES`,
      )
  }
}

function parsePort(value: string): number {
  const n = Number(value)
  if (!/^\d+$/.test(value) || n < 1 || n > 65535)
    throw new RangeError(`PORT=${value} is not a port number`)
  return n
}

function parseSeconds(value: string, key: string): number {
  if (!/^\d+$/.test(value)) throw new RangeError(`${key}=${value} is not a whole number of seconds`)
  return Number(value) * 1000
}

/** `KEY=value;KEY={va;lue}` into pairs. Whitespace around keys and plain values is ignored. */
function splitPairs(text: string): Array<[string, string, number]> {
  const pairs: Array<[string, string, number]> = []
  let i = 0
  while (i < text.length) {
    const eq = text.indexOf('=', i)
    const semi = text.indexOf(';', i)
    if (eq === -1 || (semi !== -1 && semi < eq)) {
      const rest = text.slice(i, semi === -1 ? undefined : semi).trim()
      // The text is not shown: it may be the tail of a password that held a ";".
      if (rest !== '')
        throw new RangeError(`connection string has text without "=" at position ${i}`)
      if (semi === -1) break
      i = semi + 1
      continue
    }
    const start = i
    const key = text.slice(i, eq).trim()
    if (key === '') throw new RangeError('connection string has a value without a keyword')
    const j = eq + 1
    let k = j
    while (text[k] === ' ') k++
    let value: string
    if (text[k] === '{') {
      const close = text.indexOf('}', k + 1)
      if (close === -1) throw new RangeError(`unclosed "{" in the value of ${key}`)
      value = text.slice(k + 1, close)
      const next = text.indexOf(';', close + 1)
      if (text.slice(close + 1, next === -1 ? undefined : next).trim() !== '') {
        throw new RangeError(`unexpected text after "}" in the value of ${key}`)
      }
      i = next === -1 ? text.length : next + 1
    } else {
      const end = text.indexOf(';', j)
      value = text.slice(j, end === -1 ? undefined : end)
      // Passwords may start or end with spaces; other values are trimmed.
      if (key.toUpperCase() !== 'PWD') value = value.trim()
      i = end === -1 ? text.length : end + 1
    }
    pairs.push([key, value, start])
  }
  return pairs
}
