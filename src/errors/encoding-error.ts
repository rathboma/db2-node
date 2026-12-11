/**
 * Character encoding errors raised by src/encoding/.
 *
 * DRDA tags every piece of character data with a CCSID (Coded Character Set
 * Identifier). These errors say which CCSID could not be handled and why, so a
 * caller can tell an unknown code page from one that is only decode-capable.
 */
export type EncodingOperation = 'decode' | 'encode'

// TODO: extend Db2Error once it exists in src/errors/ (wire layer, #17).
export class EncodingError extends Error {
  override name = 'EncodingError'
}

/** No codec exists for the CCSID, or it cannot perform the operation. */
export class UnsupportedCcsidError extends EncodingError {
  override name = 'UnsupportedCcsidError'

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
