import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Db2AuthenticationError } from '../../../src/errors'
import { getCodec } from '../../../src/encoding'
import { EncAlg, SecMec } from '../../../src/protocol/commands'
import type { AccsecReply } from '../../../src/protocol/commands'
import {
  EusridpwdKeyAgreement,
  accepts,
  aesCbcEncrypt,
  aesKey,
  desCbcEncrypt,
  nextProposal,
  proposals,
  readAccsecReply,
} from '../../../src/session/auth'
import { CP, readDdmObject } from '../../../src/protocol/ddm'
import { ddm, hex } from '../../helpers/ddm-build'
import type { MechanismOptions } from '../../../src/session/auth'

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

const AES_PRIME = BigInt(
  '0xf24f63150eaa97cce78f5710c45fafbeb71cf6a8724f63140eaa97cce78f5710' +
    'c45fafbeb71cf6a8724f631308e32b26ea1594889cbbfc91f6df7524352ef979',
)
const AES_GENERATOR = BigInt(
  '0xe8ce9e0844c67a009fb7843cd945a058935da51b028a49e5a91f831b78364491' +
    'cd0e0a8f72345df80769549926fd16ecd6f6859481647ca9efb2baac7bc09a92',
)
const bytes64 = (v: bigint) => Buffer.from(v.toString(16).padStart(128, '0'), 'hex')

describe('EUSRIDPWD with AES', () => {
  // One connect by IBM's JDBC driver (encryptionAlgorithm=2) to Db2 11.5.8,
  // watched through the Java crypto API: shared secret, server token, and the
  // key, IV and ciphertexts it used. The credentials are the test instance's.
  const secret = Buffer.from(
    '1005fceb320a0e8427fe1ac46ae98671a405e49398a52fe28756a7ac7f9b8b16' +
      'a40490010a8a00f05e5d8f75ea814f6c1248c03f0ceeb3b0acf088411b5dfb26',
    'hex',
  )
  const serverToken = Buffer.from(
    '672dea99f988af5d19260edeba6c6dd6d62eca9ae44426085ec4e6c6de05153a' +
      '30fad733ff943897b0376d62b9076c608f9d8c6cfdca26bb4132290e49b938f8',
    'hex',
  )
  const ebcdic = getCodec(500)

  it('derives the key and IV as IBM JCC does', () => {
    expect(aesKey(secret).toString('hex')).toBe(
      '3904fecc36a28abcfa2cc94974005d3b2a8be4335c5acca40064debdf62d5695',
    )
    const key = aesKey(secret)
    const iv = serverToken.subarray(24, 40)
    expect(iv.toString('hex')).toBe('5ec4e6c6de05153a30fad733ff943897')
    expect(aesCbcEncrypt(key, iv, ebcdic.encode('db2inst1')).toString('hex')).toBe(
      '89821c01321fa940e2486659e5b98948',
    )
    expect(aesCbcEncrypt(key, iv, ebcdic.encode('password')).toString('hex')).toBe(
      'e556141d524f7fc733cdca249bb196d5',
    )
  })

  it('agrees a key over the 512-bit group and encrypts like the server decrypts', () => {
    const client = new EusridpwdKeyAgreement(EncAlg.AES)
    expect(client.publicKey).toHaveLength(64)
    expect(big(client.publicKey) < AES_PRIME).toBe(true)
    const serverPrivate = big(crypto.randomBytes(64)) % AES_PRIME
    const token = bytes64(modPow(AES_GENERATOR, serverPrivate, AES_PRIME))
    const shared = bytes64(modPow(big(client.publicKey), serverPrivate, AES_PRIME))
    const [user, password] = client.encrypt(token, [Buffer.from('db2inst1'), Buffer.from('pw')])
    const decipher = (data: Buffer) => {
      const d = crypto.createDecipheriv('aes-256-cbc', aesKey(shared), token.subarray(24, 40))
      return Buffer.concat([d.update(data), d.final()]).toString()
    }
    expect(user).toHaveLength(16)
    expect(decipher(user!)).toBe('db2inst1')
    expect(decipher(password!)).toBe('pw')
  })

  it.each([
    ['a DES-sized', Buffer.alloc(32, 1)],
    ['one', bytes64(1n)],
    ['p - 1', bytes64(AES_PRIME - 1n)],
    ['above p', Buffer.alloc(64, 0xff)],
  ])('refuses %s server token', (_, token) => {
    expect(() => new EusridpwdKeyAgreement(EncAlg.AES).encrypt(token, [Buffer.from('x')])).toThrow(
      Db2AuthenticationError,
    )
  })
})

const one = (bytes: Buffer) => readDdmObject(bytes, 0)
const opts = (
  securityMechanism: MechanismOptions['securityMechanism'] = 'auto',
  encryptionAlgorithm: MechanismOptions['encryptionAlgorithm'] = 'auto',
): MechanismOptions => ({ securityMechanism, encryptionAlgorithm })
const reply = (secmec: number[], encalg?: number[], secchkcd?: number): AccsecReply => ({
  secmec,
  encalg,
  secchkcd,
  sectkn: undefined,
})
const label = (p: { secmec: number; encalg?: number }) =>
  p.secmec === SecMec.USRIDPWD ? 'clear' : p.encalg === EncAlg.AES ? 'aes' : 'des'

describe('security mechanism choice', () => {
  it('encrypts outside TLS, AES first, and uses clear text inside it, unless told', () => {
    expect(proposals(opts(), false).map(label)).toEqual(['aes', 'des', 'clear'])
    expect(proposals(opts(), true).map(label)).toEqual(['clear', 'aes', 'des'])
    expect(proposals(opts('USRIDPWD'), false).map(label)).toEqual(['clear'])
    expect(proposals(opts('EUSRIDPWD'), true).map(label)).toEqual(['aes', 'des'])
    expect(proposals(opts('EUSRIDPWD', 'DES'), false).map(label)).toEqual(['des'])
    // A chosen cipher means encrypt: no clear text outside TLS.
    expect(proposals(opts('auto', 'AES'), false).map(label)).toEqual(['aes'])
    expect(proposals(opts('auto', 'DES'), true).map(label)).toEqual(['clear', 'des'])
  })

  it('accepts a reply only when it names the mechanism and the cipher', () => {
    const [aes, des, clear] = proposals(opts(), false)
    expect(accepts(reply([9], [2]), aes!)).toBe(true)
    expect(accepts(reply([9], [1]), aes!)).toBe(false)
    // A server without ENCALG uses DES.
    expect(accepts(reply([9]), aes!)).toBe(false)
    expect(accepts(reply([9]), des!)).toBe(true)
    expect(accepts(reply([7, 9, 10], [2], 0x1b), des!)).toBe(false)
    expect(accepts(reply([3]), clear!)).toBe(true)
    // The server's key must be the size of the group proposed.
    const withToken = (n: number): AccsecReply => ({ ...reply([9], [2]), sectkn: Buffer.alloc(n) })
    expect(accepts(withToken(64), aes!)).toBe(true)
    expect(accepts(withToken(32), aes!)).toBe(false)
    expect(accepts({ ...reply([9]), sectkn: Buffer.alloc(32) }, des!)).toBe(true)
  })

  it('reads a parameter error to an ACCSEC with ENCALG as a refusal', () => {
    const all = proposals(opts(), false)
    const svrcod = ddm(CP.SVRCOD, hex('0008'))
    const prmnsprm = [one(ddm(CP.PRMNSPRM, svrcod, ddm(CP.CODPNT, hex('1909'))))]
    const ctx = {
      context: 'negotiating security',
      codec: getCodec(500),
      sqlcard: { littleEndian: true, codec: getCodec(1208) },
    }
    const refusal = readAccsecReply(prmnsprm, all[0]!, all, ctx)
    expect(refusal).toMatchObject({ secmec: [9, 3], encalg: undefined, secchkcd: 1 })
    expect(label(nextProposal(all, [all[0]!], refusal))).toBe('des')
    // Without ENCALG in the ACCSEC, the error stands.
    expect(() => readAccsecReply(prmnsprm, all[1]!, all, ctx)).toThrow(/PRMNSPRM/)
  })

  it('follows the server in auto mode, cipher included', () => {
    const all = proposals(opts(), false)
    const [aes, des] = all
    expect(label(nextProposal(all, [aes!], reply([3, 5])))).toBe('clear')
    expect(label(nextProposal(all, [aes!], reply([9], [1])))).toBe('des')
    // A server that does not know ENCALG and refused the 64-byte token.
    expect(label(nextProposal(all, [aes!], reply([9], undefined, 0x0a)))).toBe('des')
    const tls = proposals(opts(), true)
    expect(label(nextProposal(tls, [tls[0]!], reply([7, 9, 10], [1, 2], 1)))).toBe('aes')
    expect(() => nextProposal(all, [aes!, des!], reply([9], [1]))).toThrow(Db2AuthenticationError)
  })

  it('does not replace a mechanism or cipher the caller chose', () => {
    const clear = proposals(opts('USRIDPWD'), false)
    expect(() => nextProposal(clear, clear, reply([7, 9, 10]))).toThrow(/EUSRIDPWD \(9\)/)
    const des = proposals(opts('EUSRIDPWD', 'DES'), false)
    expect(() => nextProposal(des, des, reply([7, 9, 10], [2], 0x1b))).toThrow(
      /server supports AES \(2\), the driver DES \(1\)/,
    )
    const auto = proposals(opts(), false)
    expect(() => nextProposal(auto, auto.slice(0, 1), reply([11]))).toThrow(/KERSEC/)
    // A server without ENCALG uses DES, and the error says so.
    const aes = proposals(opts('EUSRIDPWD', 'AES'), false)
    expect(() => nextProposal(aes, aes, reply([9]))).toThrow(/server supports DES \(1\)/)
  })
})
