/** Options shared by every driver error. */
export interface Db2ErrorOptions {
  /** The error that caused this one, if any. */
  cause?: unknown
}

/**
 * Base class for every error the driver throws. Callers can catch `Db2Error`
 * to handle anything from the driver, or a subclass for one kind of failure.
 */
export class Db2Error extends Error {
  constructor(message: string, options: Db2ErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = new.target.name
  }
}
