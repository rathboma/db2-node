// Public entry point. Only what is exported here is public API.
export { VERSION } from './version'
export type { TraceOption, TraceSink } from './trace'
export { Connection, Pool, Transaction, connect, createPool } from './client'
export type {
  AcquireOptions,
  ExecuteOptions,
  PoolOptions,
  PoolStats,
  TransactionOptions,
} from './client'
export type { ExecuteResult, SqlWarning } from './statement'
export { parseConnectionString } from './session'
export type {
  ClientInfo,
  ConnectOptions,
  IsolationLevel,
  SecurityMechanism,
  ServerProfile,
} from './session'
export type { TlsOptions } from './transport'
export {
  Db2AuthenticationError,
  Db2CancelledError,
  Db2ConnectionError,
  Db2Error,
  Db2ProtocolError,
  Db2ReplyError,
  Db2SqlError,
  EncodingError,
  UnsupportedCcsidError,
} from './errors'
export type { AuthErrorCode, ConnectionErrorCode, SqlErrorCode } from './errors'
export { TypedParameter, typed } from './types'
export type { ParameterTypeName, TypeOptions, TypedOptions } from './types'
