/**
 * Code points whose data must never appear in trace output.
 * Values are from the DDM reference (Open Group C116).
 */

/** Parameters that carry secrets: their data is always masked. */
export const SECRET_PARAMS: ReadonlySet<number> = new Set([
  0x11a1, // DDM: PASSWORD
  0x11de, // DDM: NEWPASSWORD
  0x11dc, // DDM: SECTKN (security token, may hold encrypted credentials)
])

/**
 * Objects that contain secret parameters. If their payload cannot be parsed
 * into parameters, the whole payload is masked rather than risk showing a
 * password as raw bytes.
 */
export const SECRET_CONTAINERS: ReadonlySet<number> = new Set([
  0x106d, // DDM: ACCSEC
  0x106e, // DDM: SECCHK
  0x14ac, // DDM: ACCSECRD
  0x1219, // DDM: SECCHKRM
])

/** Names for the code points above, so masked output is readable before the registry loads. */
export const SECRET_NAMES: Record<number, string> = {
  0x11a1: 'PASSWORD',
  0x11de: 'NEWPASSWORD',
  0x11dc: 'SECTKN',
  0x106d: 'ACCSEC',
  0x106e: 'SECCHK',
  0x14ac: 'ACCSECRD',
  0x1219: 'SECCHKRM',
}

/**
 * Offset of the first byte pair that is a secret parameter or security
 * object code point, or undefined. Used to mask bytes that did not parse.
 */
export function findSecretCodePoint(data: Uint8Array): number | undefined {
  for (let i = 0; i + 1 < data.length; i++) {
    const cp = (data[i]! << 8) | data[i + 1]!
    if (SECRET_PARAMS.has(cp) || SECRET_CONTAINERS.has(cp)) return Math.max(0, i - 2)
  }
  return undefined
}
