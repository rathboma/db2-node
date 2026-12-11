// Errors are shared by every layer and import nothing above them.
export { Db2Error } from './db2-error'
export type { Db2ErrorOptions } from './db2-error'
export { Db2ProtocolError } from './protocol-error'
export type { ProtocolErrorOptions } from './protocol-error'
export { Db2ConnectionError } from './connection-error'
export type { ConnectionErrorCode, ConnectionErrorOptions } from './connection-error'
