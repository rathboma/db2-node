import crypto from 'node:crypto'
import { Db2AuthenticationError } from '../../errors'

/** A Diffie-Hellman group from the DRDA reference, with its public key size. */
export interface DhGroup {
  readonly prime: bigint
  readonly generator: bigint
  /** Bytes in a public key or shared secret: the size of the prime. */
  readonly bytes: number
}

/**
 * One Diffie-Hellman key pair. The DRDA groups are 256 and 512 bits: OpenSSL 3
 * refuses the first, and both are computed with BigInt here. That is not
 * constant time; the groups are small anyway, and TLS is the strong option.
 */
export class DhKeyPair {
  private readonly privateKey: bigint
  /** Our public key, `group.bytes` long, for ACCSEC's SECTKN. */
  readonly publicKey: Buffer

  constructor(readonly group: DhGroup) {
    // Uniform enough in [2, p - 2]: 8 extra random bytes make the bias negligible.
    const random = crypto.randomBytes(group.bytes + 8)
    this.privateKey = (toBigInt(random) % (group.prime - 3n)) + 2n
    random.fill(0)
    this.publicKey = toBytes(modPow(group.generator, this.privateKey, group.prime), group.bytes)
  }

  /**
   * The shared secret with the server's public key, big-endian and padded to
   * `group.bytes`. The caller zeroes it after use. Throws
   * Db2AuthenticationError when the server's key is not a valid group member.
   */
  sharedSecret(serverToken: Uint8Array): Buffer {
    const { prime, bytes } = this.group
    if (serverToken.length !== bytes) {
      throw new Db2AuthenticationError(
        'SECTKN_INVALID',
        `server security token is ${serverToken.length} bytes, expected ${bytes}`,
      )
    }
    const peer = toBigInt(serverToken)
    if (peer <= 1n || peer >= prime - 1n) {
      throw new Db2AuthenticationError('SECTKN_INVALID', 'server security token is not a valid key')
    }
    return toBytes(modPow(peer, this.privateKey, prime), bytes)
  }
}

export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    b = (b * b) % mod
    e >>= 1n
  }
  return result
}

function toBigInt(bytes: Uint8Array): bigint {
  return bytes.length === 0 ? 0n : BigInt(`0x${Buffer.from(bytes).toString('hex')}`)
}

/** Big-endian, left-padded with zeros to `n` bytes. */
function toBytes(v: bigint, n: number): Buffer {
  return Buffer.from(v.toString(16).padStart(n * 2, '0'), 'hex')
}
