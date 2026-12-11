import { Db2Error } from './db2-error'

/**
 * Character encoding errors raised by src/encoding/.
 *
 * DRDA tags every piece of character data with a CCSID (Coded Character Set
 * Identifier). These errors say which CCSID could not be handled and why, so a
 * caller can tell an unknown code page from one that is only decode-capable.
 */
export type EncodingOperation = 'decode' | 'encode'

export class EncodingError extends Db2Error {}

/** No codec exists for the CCSID, or it cannot perform the operation. */
export class UnsupportedCcsidError extends EncodingError {
  constructor(
    readonly ccsid: number,
    readonly operation?: EncodingOperation,
    detail?: string,
  ) {
    super(unsupportedMessage(ccsid, operation, detail))
  }
}

function unsupportedMessage(
  ccsid: number,
  operation: EncodingOperation | undefined,
  detail: string | undefined,
): string {
  const what = operation ? `cannot ${operation} CCSID ${ccsid}` : `unsupported CCSID ${ccsid}`
  return detail ? `${what}: ${detail}` : what
}
