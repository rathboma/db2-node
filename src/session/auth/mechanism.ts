import { SecMec, secMecError } from '../../protocol/commands'
import type { SecurityMechanism } from '../options'

/** Mechanisms this driver implements, best first. */
const IMPLEMENTED = [SecMec.EUSRIDPWD, SecMec.USRIDPWD] as const

export type ImplementedSecMec = (typeof IMPLEMENTED)[number]

/** The mechanism to propose first. */
export function firstSecMec(option: SecurityMechanism, tls: boolean): ImplementedSecMec {
  if (option === 'USRIDPWD') return SecMec.USRIDPWD
  if (option === 'EUSRIDPWD') return SecMec.EUSRIDPWD
  // Inside TLS the password is already protected, and clear text works with
  // every server setting except SERVER_ENCRYPT; outside TLS, encrypt.
  return tls ? SecMec.USRIDPWD : SecMec.EUSRIDPWD
}

/**
 * After the server refused `proposed` and listed what it supports, the
 * mechanism to try next. Only `auto` switches; a mechanism the caller chose
 * is never replaced. Throws Db2AuthenticationError when nothing fits.
 */
export function fallbackSecMec(
  option: SecurityMechanism,
  proposed: number,
  supported: readonly number[],
): ImplementedSecMec {
  const allowed: readonly ImplementedSecMec[] =
    option === 'auto' ? IMPLEMENTED : [firstSecMec(option, false)]
  const next = allowed.find((m) => m !== proposed && supported.includes(m))
  if (next === undefined) throw secMecError(allowed, supported)
  return next
}
