/**
 * DDM security mechanism codes (SECMEC, X'11A2'), Open Group C116. The driver
 * implements USRIDPWD and EUSRIDPWD; the rest are named for error messages.
 */
export const SecMec = {
  DCESEC: 1,
  /** User id and clear-text password. */
  USRIDPWD: 3,
  USRIDONL: 4,
  USRIDNWPWD: 5,
  USRSBSPWD: 6,
  USRENCPWD: 7,
  USRSSBPWD: 8,
  /** User id and password, both encrypted with a Diffie-Hellman key. */
  EUSRIDPWD: 9,
  EUSRIDNWPWD: 10,
  KERSEC: 11,
  EUSRIDDTA: 12,
  EUSRPWDDTA: 13,
  EUSRNPWDDTA: 14,
  PLGIN: 15,
  EUSRIDONL: 16,
} as const

export type SecMec = (typeof SecMec)[keyof typeof SecMec]

const NAMES = new Map<number, string>(Object.entries(SecMec).map(([k, v]) => [v, k]))

/** `USRIDPWD (3)`, or just the number for an unknown mechanism. */
export function secMecName(secmec: number): string {
  const name = NAMES.get(secmec)
  return name ? `${name} (${secmec})` : String(secmec)
}
