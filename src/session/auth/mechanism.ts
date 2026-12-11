import { Db2ReplyError } from '../../errors'
import { EncAlg, SecMec, expectReply, parseAccsecrd, secMecError } from '../../protocol/commands'
import type { AccsecReply, ExpectReplyOptions } from '../../protocol/commands'
import { CP } from '../../protocol/ddm'
import type { DdmObject } from '../../protocol/ddm'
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
 * takes it. A cipher the caller chose means encrypt: outside TLS, `auto`
 * then never falls back to clear text.
 */
export function proposals(options: MechanismOptions, tls: boolean): readonly Proposal[] {
  const { securityMechanism: mechanism, encryptionAlgorithm: algorithm } = options
  const encrypted = algorithm === 'AES' ? [AES] : algorithm === 'DES' ? [DES] : [AES, DES]
  if (mechanism === 'USRIDPWD') return [CLEAR]
  if (mechanism === 'EUSRIDPWD') return encrypted
  if (tls) return [CLEAR, ...encrypted]
  return algorithm === 'auto' ? [...encrypted, CLEAR] : encrypted
}

/** The proposal names a cipher in ACCSEC's ENCALG; DES goes without, as servers assume it. */
export function sendsEncalg(proposal: Proposal): boolean {
  return proposal.secmec === SecMec.EUSRIDPWD && proposal.encalg !== EncAlg.DES
}

/** Bytes in the Diffie-Hellman public key for a cipher. */
const TOKEN_BYTES = { [EncAlg.DES]: 32, [EncAlg.AES]: 64 } as const

/** Replies a server that does not know ENCALG may give instead of ACCSECRD. */
const PARAMETER_ERRORS = new Set<number>([CP.SYNTAXRM, CP.PRMNSPRM, CP.VALNSPRM, CP.CMDCHKRM])

/**
 * The ACCSECRD among an ACCSEC's replies. A server that does not know ENCALG
 * may answer a proposal that sent it with a parameter error instead: that
 * reads as a refusal listing every mechanism, with no ciphers (so DES), and
 * the next proposal sends no ENCALG.
 */
export function readAccsecReply(
  replies: readonly DdmObject[],
  proposal: Proposal,
  candidates: readonly Proposal[],
  options: ExpectReplyOptions,
): AccsecReply {
  try {
    return parseAccsecrd(expectReply(replies, CP.ACCSECRD, options))
  } catch (err) {
    const unknownParameter = err instanceof Db2ReplyError && PARAMETER_ERRORS.has(err.codePoint)
    if (!unknownParameter || !sendsEncalg(proposal)) throw err
    const secmec = [...new Set(candidates.map((p) => p.secmec))]
    return { secmec, secchkcd: 0x01, sectkn: undefined, encalg: undefined }
  }
}

/** The server took `proposal`: it names it, reports no problem, and agrees on the cipher. */
export function accepts(reply: AccsecReply, proposal: Proposal): boolean {
  if ((reply.secchkcd ?? 0) !== 0 || !reply.secmec.includes(proposal.secmec)) return false
  if (proposal.secmec !== SecMec.EUSRIDPWD) return true
  // A server that knows no ENCALG answers without one, and uses DES. Its key
  // must be the size of ours, or it used another group.
  if (reply.sectkn && reply.sectkn.length !== TOKEN_BYTES[proposal.encalg]) return false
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
    ciphers.length > 0 && reply.secmec.includes(SecMec.EUSRIDPWD)
      ? { offered: ciphers, supported: reply.encalg ?? [EncAlg.DES] }
      : undefined
  throw secMecError(mechanisms, reply.secmec, mismatch)
}
