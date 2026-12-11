import { Db2Error } from './db2-error'
import type { Db2ErrorOptions } from './db2-error'

/** Why the server refused the credentials. */
export type AuthErrorCode =
  /** The server supports none of the security mechanisms the driver can use. */
  | 'SECMEC_NOT_SUPPORTED'
  | 'PASSWORD_INVALID'
  | 'PASSWORD_EXPIRED'
  | 'PASSWORD_MISSING'
  | 'USER_INVALID'
  | 'USER_MISSING'
  | 'USER_REVOKED'
  | 'NEW_PASSWORD_INVALID'
  /** The encrypted security token was missing or could not be decrypted. */
  | 'SECTKN_INVALID'
  /** Any other refusal; see `secchkcd`. */
  | 'AUTH_FAILED'

export interface AuthErrorOptions extends Db2ErrorOptions {
  /** DDM security check code (SECCHKCD) from the server, when it sent one. */
  secchkcd?: number
}

/** The server rejected the user id, password or security mechanism. */
export class Db2AuthenticationError extends Db2Error {
  readonly code: AuthErrorCode
  readonly secchkcd: number | undefined

  constructor(code: AuthErrorCode, message: string, options: AuthErrorOptions = {}) {
    super(message, options)
    this.code = code
    this.secchkcd = options.secchkcd
  }
}
