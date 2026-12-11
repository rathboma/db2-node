import crypto from 'node:crypto'
import { EncAlg } from '../../protocol/commands'
import { DhKeyPair } from './dh'
import type { DhGroup } from './dh'

// DDM: EUSRIDPWD (security mechanism 9). The client and server agree on a
// key with Diffie-Hellman, then the client sends its user id and password
// encrypted in CBC mode. ACCSEC's ENCALG picks the cipher:
//
// - DES (1, the default): a 256-bit group; the key is the middle 8 bytes of
//   the shared secret and the IV the middle 8 bytes of the server's token, as
//   in the DRDA reference (Apache Derby and pydrda do the same).
// - AES (2): a 512-bit group; the 256-bit key is built from SHA-1 of each
//   half of the shared secret (see aesKey) and the IV is the middle 16 bytes
//   of the server's token. Found by watching IBM's JDBC driver through the
//   Java crypto API against Db2 11.5.8 with ALTERNATE_AUTH_ENC AES_ONLY.
//
// Db2 LUW accepts AES with AUTHENTICATION=SERVER_ENCRYPT whatever
// ALTERNATE_AUTH_ENC says, and refuses DES when it is AES_ONLY or AES_CMP.

/** Cipher for EUSRIDPWD, by its ENCALG value. */
export type EncryptionAlgorithmCode = (typeof EncAlg)[keyof typeof EncAlg]

const DES_GROUP: DhGroup = {
  prime: 0xc62112d73ee613f0947ab31f0f6846a1bff5b3a4ca0d60bc1e4c7a0d8c16b3e3n,
  generator: 0x4690fa1f7b9e1d4442c86c9114603fdecf071edcec5f626e21e256aed9ea34e4n,
  bytes: 32,
}

const AES_GROUP: DhGroup = {
  prime: BigInt(
    '0xf24f63150eaa97cce78f5710c45fafbeb71cf6a8724f63140eaa97cce78f5710' +
      'c45fafbeb71cf6a8724f631308e32b26ea1594889cbbfc91f6df7524352ef979',
  ),
  generator: BigInt(
    '0xe8ce9e0844c67a009fb7843cd945a058935da51b028a49e5a91f831b78364491' +
      'cd0e0a8f72345df80769549926fd16ecd6f6859481647ca9efb2baac7bc09a92',
  ),
  bytes: 64,
}

const DES_BLOCK = 8
const AES_BLOCK = 16

/**
 * One EUSRIDPWD key agreement. Create it before ACCSEC, send `publicKey` as
 * ACCSEC's SECTKN (with ENCALG for AES), then call `encrypt` with the SECTKN
 * from ACCSECRD.
 */
export class EusridpwdKeyAgreement {
  private readonly keys: DhKeyPair

  constructor(readonly algorithm: EncryptionAlgorithmCode = EncAlg.DES) {
    this.keys = new DhKeyPair(algorithm === EncAlg.AES ? AES_GROUP : DES_GROUP)
  }

  /** Our public key, for ACCSEC's SECTKN: 32 bytes for DES, 64 for AES. */
  get publicKey(): Buffer {
    return this.keys.publicKey
  }

  /**
   * Encrypt each value (already encoded in the DDM CCSID) with the key agreed
   * with `serverToken`. Returns one ciphertext per value, in order.
   */
  encrypt(serverToken: Uint8Array, values: readonly Uint8Array[]): Buffer[] {
    const secret = this.keys.sharedSecret(serverToken)
    const aes = this.algorithm === EncAlg.AES
    const key = aes ? aesKey(secret) : Buffer.from(middle(secret, DES_BLOCK))
    const iv = Buffer.from(middle(serverToken, aes ? AES_BLOCK : DES_BLOCK))
    try {
      return values.map((v) => (aes ? aesCbcEncrypt(key, iv, v) : desCbcEncrypt(key, iv, v)))
    } finally {
      secret.fill(0)
      key.fill(0)
    }
  }
}

/** The `n` bytes in the middle of `bytes`. */
function middle(bytes: Uint8Array, n: number): Uint8Array {
  const start = (bytes.length - n) / 2
  return bytes.subarray(start, start + n)
}

/**
 * The AES-256 key from a 64-byte shared secret: SHA-1 of each 32-byte half,
 * the two 20-byte digests overlapped by 8 bytes (XORed there) to make 32.
 */
export function aesKey(secret: Uint8Array): Buffer {
  const half = secret.length / 2
  const first = crypto.createHash('sha1').update(secret.subarray(0, half)).digest()
  const second = crypto.createHash('sha1').update(secret.subarray(half)).digest()
  const key = Buffer.alloc(32)
  first.copy(key, 0, 0, 12)
  for (let i = 0; i < 8; i++) key[12 + i] = first[12 + i]! ^ second[i]!
  second.copy(key, 20, 8, 20)
  first.fill(0)
  second.fill(0)
  return key
}

/** AES-256 in CBC mode with PKCS#7 padding. */
export function aesCbcEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv)
  return Buffer.concat([cipher.update(data), cipher.final()])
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
