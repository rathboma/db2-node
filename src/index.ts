// Public entry point. Only what is exported here is public API.
export { VERSION } from './version'
export type { TraceOption, TraceSink } from './trace'
export { Connection, Pool, Transaction, connect, createPool } from './client'
export type {
  AcquireOptions,
  ExecuteOptions,
  PoolOptions,
  PoolStats,
  QueryArgs,
  QueryArgsWith,
  RowStream,
  TransactionOptions,
} from './client'
export type {
  ArrayRowOptions,
  BatchOptions,
  BatchResult,
  CallOptions,
  CallResult,
  Cursor,
  ExecuteResult,
  LobMode,
  ObjectRow,
  ObjectRowOptions,
  PreparedStatement,
  QueryOptions,
  QueryResult,
  ResultRow,
  ResultSet,
  RowMode,
  SqlWarning,
} from './statement'
export { LobStream } from './statement'
export type { ColumnDescriptor } from './protocol/sql'
export { parseConnectionString } from './session'
export type {
  ClientInfo,
  ConnectOptions,
  EncryptionAlgorithm,
  IsolationLevel,
  ParsedConnectionString,
  RequestOptions,
  SecurityMechanism,
  ServerProfile,
} from './session'
export type { ManagerLevels } from './protocol/commands'
export type { TlsOptions } from './transport'
export {
  Db2AuthenticationError,
  Db2BatchError,
  Db2CancelledError,
  Db2ConnectionError,
  Db2Error,
  Db2ProtocolError,
  Db2ReplyError,
  Db2SqlError,
  EncodingError,
  UnsupportedCcsidError,
} from './errors'
export type {
  AuthErrorCode,
  AuthErrorOptions,
  ConnectionErrorCode,
  ConnectionErrorOptions,
  Db2ErrorOptions,
  EncodingOperation,
  ProtocolErrorOptions,
  ReplyErrorOptions,
  SqlErrorCode,
  SqlErrorOptions,
} from './errors'
export type { BatchRowError } from './errors'
export { TypedParameter, typed } from './types'
export type { LobSource, ParameterTypeName, TypeOptions, TypedOptions } from './types'
