// Public entry point. Only what is exported here is public API.
export { VERSION } from './version'
export type { TraceOption, TraceSink } from './trace'
export { Connection, connect } from './client'
export { parseConnectionString } from './session'
export type { ConnectOptions, SecurityMechanism, ServerProfile } from './session'
export type { TlsOptions } from './transport'
export {
  Db2AuthenticationError,
  Db2ConnectionError,
  Db2Error,
  Db2ProtocolError,
  Db2ReplyError,
  EncodingError,
  UnsupportedCcsidError,
} from './errors'
export type { AuthErrorCode, ConnectionErrorCode } from './errors'
