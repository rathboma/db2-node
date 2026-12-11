// Public entry point. Only what is exported here is public API.
export { VERSION } from './version'
export type { TraceOption, TraceSink } from './trace'
export { Connection, Transaction, connect } from './client'
export type { ExecuteOptions, RowStream, StreamOptions, TransactionOptions } from './client'
export type {
  Cursor,
  DefaultQueryOptions,
  ExecuteResult,
  ObjectRow,
  PreparedStatement,
  QueryOptions,
  QueryResult,
  ResultRow,
  RowMode,
  RowOf,
  SqlWarning,
} from './statement'
export type { ColumnDescriptor } from './protocol/sql'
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
