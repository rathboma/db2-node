import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Db2AuthenticationError } from '../../../src/errors'
import { SecMec } from '../../../src/protocol/commands'
import {
  EusridpwdKeyAgreement,
  desCbcEncrypt,
  fallbackSecMec,
  firstSecMec,
} from '../../../src/session/auth'

const PRIME = 0xc62112d73ee613f0947ab31f0f6846a1bff5b3a4ca0d60bc1e4c7a0d8c16b3e3n
const GENERATOR = 0x4690fa1f7b9e1d4442c86c9114603fdecf071edcec5f626e21e256aed9ea34e4n

function modPow(b: bigint, e: bigint, m: bigint): bigint {
  let r = 1n
  b %= m
  for (; e > 0n; e >>= 1n, b = (b * b) % m) if (e & 1n) r = (r * b) % m
  return r
}
const big = (b: Uint8Array) => BigInt(`0x${Buffer.from(b).toString('hex')}`)
const bytes32 = (v: bigint) => Buffer.from(v.toString(16).padStart(64, '0'), 'hex')

describe('desCbcEncrypt', () => {
  it('is single DES (FIPS 81 test vector)', () => {
    const key = Buffer.from('0123456789abcdef', 'hex')
    const iv = Buffer.from('1234567890abcdef', 'hex')
    const plain = Buffer.from('Now is the time for all ', 'latin1')
    // PKCS#5 adds a whole block of padding to 24 bytes; the first 24 are the vector.
    expect(desCbcEncrypt(key, iv, plain).subarray(0, 24).toString('hex')).toBe(
      'e5c7cdde872bf27c43e934008c389c0f683788499a7c05f6',
    )
  })
})

describe('EusridpwdKeyAgreement', () => {
  it('agrees a key with a server and encrypts like the server decrypts', () => {
    const client = new EusridpwdKeyAgreement()
    expect(client.publicKey).toHaveLength(32)
    // Play the server: its own key pair, and the shared secret from our public key.
    const serverPrivate = big(crypto.randomBytes(32)) % PRIME
    const serverToken = bytes32(modPow(GENERATOR, serverPrivate, PRIME))
    const secret = bytes32(modPow(big(client.publicKey), serverPrivate, PRIME))
    const [user, password] = client.encrypt(serverToken, [
      Buffer.from('db2inst1'),
      Buffer.from('pw'),
    ])
    const decipher = (data: Buffer) => {
      const key = secret.subarray(12, 20)
      const d = crypto.createDecipheriv(
        'des-ede3-cbc',
        Buffer.concat([key, key, key]),
        serverToken.subarray(12, 20),
      )
      return Buffer.concat([d.update(data), d.final()]).toString()
    }
    expect(user).toHaveLength(16)
    expect(decipher(user!)).toBe('db2inst1')
    expect(decipher(password!)).toBe('pw')
  })

  it('makes a new key pair each time', () => {
    expect(new EusridpwdKeyAgreement().publicKey).not.toEqual(new EusridpwdKeyAgreement().publicKey)
  })

  it.each([
    ['short', Buffer.alloc(16, 1)],
    ['zero', Buffer.alloc(32)],
    ['one', bytes32(1n)],
    ['p - 1', bytes32(PRIME - 1n)],
    ['above p', Buffer.alloc(32, 0xff)],
  ])('refuses a %s server token', (_, token) => {
    expect(() => new EusridpwdKeyAgreement().encrypt(token, [Buffer.from('x')])).toThrow(
      Db2AuthenticationError,
    )
  })
})

describe('security mechanism choice', () => {
  it('encrypts outside TLS and uses clear text inside it, unless told', () => {
    expect(firstSecMec('auto', false)).toBe(SecMec.EUSRIDPWD)
    expect(firstSecMec('auto', true)).toBe(SecMec.USRIDPWD)
    expect(firstSecMec('USRIDPWD', false)).toBe(SecMec.USRIDPWD)
    expect(firstSecMec('EUSRIDPWD', true)).toBe(SecMec.EUSRIDPWD)
  })

  it('follows the server only in auto mode', () => {
    expect(fallbackSecMec('auto', 9, [3, 5])).toBe(3)
    expect(fallbackSecMec('auto', 3, [7, 9, 10])).toBe(9)
    expect(() => fallbackSecMec('USRIDPWD', 3, [7, 9, 10])).toThrow(/EUSRIDPWD \(9\)/)
    expect(() => fallbackSecMec('EUSRIDPWD', 9, [3])).toThrow(Db2AuthenticationError)
    expect(() => fallbackSecMec('auto', 9, [11])).toThrow(/KERSEC/)
  })
})
