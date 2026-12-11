import crypto from 'node:crypto'
import { Db2AuthenticationError } from '../../errors'

// DDM: EUSRIDPWD (security mechanism 9). The client and server agree on a
// key with Diffie-Hellman over a fixed 256-bit group, then the client sends
// its user id and password encrypted with DES in CBC mode. The group, key and
// IV derivation match the DRDA reference (also used by Apache Derby, IBM JCC
// and pydrda); the server must be configured to allow it, e.g. Db2
// AUTHENTICATION=SERVER_ENCRYPT.

/** DRDA's Diffie-Hellman prime for EUSRIDPWD with DES. */
const PRIME = 0xc62112d73ee613f0947ab31f0f6846a1bff5b3a4ca0d60bc1e4c7a0d8c16b3e3n
/** DRDA's Diffie-Hellman generator for that prime. */
const GENERATOR = 0x4690fa1f7b9e1d4442c86c9114603fdecf071edcec5f626e21e256aed9ea34e4n
const TOKEN_LENGTH = 32
/** The DES key and IV are the "middle" 8 bytes of the shared secret and server token. */
const MIDDLE = 12
const DES_BLOCK = 8

/**
 * One EUSRIDPWD key agreement. Create it before ACCSEC, send `publicKey` as
 * ACCSEC's SECTKN, then call `encrypt` with the SECTKN from ACCSECRD.
 */
export class EusridpwdKeyAgreement {
  // OpenSSL 3 refuses Diffie-Hellman groups under 512 bits, so the 256-bit
  // DRDA group is computed with BigInt. It is not constant time; the
  // mechanism itself is legacy (DES), and TLS is the strong option.
  private readonly privateKey: bigint
  /** Our public key, 32 bytes, for ACCSEC's SECTKN. */
  readonly publicKey: Buffer

  constructor() {
    // Uniform in [2, p - 2].
    this.privateKey = (toBigInt(crypto.randomBytes(TOKEN_LENGTH + 8)) % (PRIME - 3n)) + 2n
    this.publicKey = toBytes(modPow(GENERATOR, this.privateKey, PRIME), TOKEN_LENGTH)
  }

  /**
   * Encrypt each value (already encoded in the DDM CCSID) with the key agreed
   * with `serverToken`. Returns one ciphertext per value, in order.
   */
  encrypt(serverToken: Uint8Array, values: readonly Uint8Array[]): Buffer[] {
    if (serverToken.length !== TOKEN_LENGTH) {
      throw new Db2AuthenticationError(
        'SECTKN_INVALID',
        `server security token is ${serverToken.length} bytes, expected ${TOKEN_LENGTH}`,
      )
    }
    const peer = toBigInt(serverToken)
    if (peer <= 1n || peer >= PRIME - 1n) {
      throw new Db2AuthenticationError('SECTKN_INVALID', 'server security token is not a valid key')
    }
    const secret = toBytes(modPow(peer, this.privateKey, PRIME), TOKEN_LENGTH)
    const key = secret.subarray(MIDDLE, MIDDLE + DES_BLOCK)
    const iv = Buffer.from(serverToken.subarray(MIDDLE, MIDDLE + DES_BLOCK))
    try {
      return values.map((v) => desCbcEncrypt(key, iv, v))
    } finally {
      secret.fill(0)
    }
  }
}

/**
 * Single DES in CBC mode with PKCS#5 padding. OpenSSL 3 only offers DES in its
 * legacy provider, which Node does not load, so this runs triple DES with the
 * key repeated three times: EDE with K1 = K2 = K3 is exactly single DES.
 */
export function desCbcEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
  const k = Buffer.concat([key, key, key])
  try {
    const cipher = crypto.createCipheriv('des-ede3-cbc', k, iv)
    return Buffer.concat([cipher.update(data), cipher.final()])
  } finally {
    k.fill(0)
  }
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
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
