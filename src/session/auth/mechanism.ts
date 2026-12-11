import { EncAlg, SecMec, secMecError } from '../../protocol/commands'
import type { AccsecReply } from '../../protocol/commands'
import type { EncryptionAlgorithm, SecurityMechanism } from '../options'
import type { EncryptionAlgorithmCode } from './eusridpwd'

/** What the driver proposes in ACCSEC: a mechanism, and a cipher for EUSRIDPWD. */
export type Proposal =
  | { secmec: typeof SecMec.USRIDPWD }
  | { secmec: typeof SecMec.EUSRIDPWD; encalg: EncryptionAlgorithmCode }

export type ImplementedSecMec = Proposal['secmec']

const CLEAR: Proposal = { secmec: SecMec.USRIDPWD }
const AES: Proposal = { secmec: SecMec.EUSRIDPWD, encalg: EncAlg.AES }
const DES: Proposal = { secmec: SecMec.EUSRIDPWD, encalg: EncAlg.DES }

export interface MechanismOptions {
  securityMechanism: SecurityMechanism
  encryptionAlgorithm: EncryptionAlgorithm
}

/**
 * Every proposal the options allow, best first. `auto` encrypts on plain TCP
 * (AES before DES) and sends clear text inside verified TLS, where the
 * password is already protected and every server setting but SERVER_ENCRYPT
 * takes it.
 */
export function proposals(options: MechanismOptions, tls: boolean): readonly Proposal[] {
  const { securityMechanism: mechanism, encryptionAlgorithm: algorithm } = options
  const encrypted = algorithm === 'AES' ? [AES] : algorithm === 'DES' ? [DES] : [AES, DES]
  if (mechanism === 'USRIDPWD') return [CLEAR]
  if (mechanism === 'EUSRIDPWD') return encrypted
  return tls ? [CLEAR, ...encrypted] : [...encrypted, CLEAR]
}

/** The server took `proposal`: it names it, reports no problem, and agrees on the cipher. */
export function accepts(reply: AccsecReply, proposal: Proposal): boolean {
  if ((reply.secchkcd ?? 0) !== 0 || !reply.secmec.includes(proposal.secmec)) return false
  if (proposal.secmec !== SecMec.EUSRIDPWD) return true
  // A server that knows no ENCALG answers without one, and uses DES.
  return (reply.encalg ?? [EncAlg.DES]).includes(proposal.encalg)
}

/**
 * After the server refused proposals in `tried`, the next one it may take:
 * it lists the mechanism and, when it lists ciphers, the cipher. Throws
 * Db2AuthenticationError when none is left.
 */
export function nextProposal(
  candidates: readonly Proposal[],
  tried: readonly Proposal[],
  reply: AccsecReply,
): Proposal {
  const next = candidates.find(
    (p) =>
      !tried.includes(p) &&
      reply.secmec.includes(p.secmec) &&
      (p.secmec !== SecMec.EUSRIDPWD || !reply.encalg || reply.encalg.includes(p.encalg)),
  )
  if (next !== undefined) return next
  const mechanisms = [...new Set(candidates.map((p) => p.secmec))]
  const ciphers = candidates.flatMap((p) => (p.secmec === SecMec.EUSRIDPWD ? [p.encalg] : []))
  // Name the ciphers when they, not the mechanisms, are what failed.
  const mismatch =
    reply.encalg && ciphers.length > 0 && reply.secmec.includes(SecMec.EUSRIDPWD)
      ? { offered: ciphers, supported: reply.encalg }
      : undefined
  throw secMecError(mechanisms, reply.secmec, mismatch)
}
