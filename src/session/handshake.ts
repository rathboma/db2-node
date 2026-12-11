import os from 'node:os'
import {
  DDM_DEFAULT_CCSID,
  getCodec,
  negotiatedDdmCcsid,
  UNICODEMGR_REQUEST_LEVEL,
} from '../encoding'
import type { Codec } from '../encoding'
import { CP } from '../protocol/ddm'
import type { DdmObject } from '../protocol/ddm'
import {
  SecMec,
  authError,
  secMecError,
  secMecName,
  buildAccrdb,
  buildAccsec,
  buildExcsat,
  buildSecchk,
  expectReply,
  parseAccrdbrm,
  parseAccsecrd,
  parseExcsatrd,
  parseSecchkrm,
} from '../protocol/commands'
import type {
  AccsecReply,
  ExcsatRequest,
  ExpectReplyOptions,
  SecchkCredentials,
  ServerAttributes,
} from '../protocol/commands'
import type { SqlcardOptions } from '../protocol/sql'
import { EusridpwdKeyAgreement, fallbackSecMec, firstSecMec } from './auth'
import type { ImplementedSecMec } from './auth'
import { newCorrelationToken } from './correlation-token'
import type { NormalizedOptions } from './options'
import { buildServerProfile, classIsLittleEndian } from './server-profile'
import type { ServerProfile } from './server-profile'
import { VERSION } from '../version'

/** Sends commands as one request chain and returns each command's reply objects. */
export type Exchange = (commands: Buffer[]) => Promise<DdmObject[][]>

/** Client product id sent in ACCRDB: `DNC` plus version digits `vvrrm`. */
export const CLIENT_PRODUCT_ID = `DNC${productDigits(VERSION)}`
/** Data representation the driver asks for: little-endian numbers, as Db2 LUW on x86 uses. */
const TYPDEFNAM = 'QTDSQLX86'
/** Character data in UTF-8 (single and mixed byte) and UTF-16 (double byte), as JCC asks. */
const TYPDEFOVR = { sbc: 1208, dbc: 1200, mbc: 1208 }

/** Manager levels sent in EXCSAT, the same as the Db2 11.5 CLI. */
const MANAGERS = new Map([
  [CP.AGENT, 10],
  [CP.SQLAM, 11],
  [CP.CMNTCPIP, 5],
  [CP.RDB, 12],
  [CP.SECMGR, 10],
  [CP.UNICODEMGR, UNICODEMGR_REQUEST_LEVEL],
])

/** SQLCARDs during ACCRDB use the representation and CCSIDs requested in it. */

/**
 * Run the DRDA connect flow: EXCSAT and ACCSEC in one round trip, a second
 * ACCSEC if the server wants another security mechanism, then SECCHK and
 * ACCRDB in one round trip.
 */
export async function handshake(
  exchange: Exchange,
  options: NormalizedOptions,
  trace: (message: string) => void = () => {},
): Promise<ServerProfile> {
  const security = await exchangeAttributes(exchange, options, trace)
  const { attrs, codec } = security
  const creds = credentials(security, options)
  const secchk = buildSecchk(options.database, creds, codec)
  if (creds.secmec === SecMec.EUSRIDPWD) {
    creds.encryptedUser.fill(0)
    creds.encryptedPassword.fill(0)
  }
  const accrdb = buildAccrdb(
    {
      rdbnam: options.database,
      prdid: CLIENT_PRODUCT_ID,
      typdefnam: TYPDEFNAM,
      typdefovr: TYPDEFOVR,
      crrtkn: newCorrelationToken(codec),
    },
    codec,
  )
  let replies: DdmObject[][]
  try {
    replies = await exchange([secchk, accrdb])
  } finally {
    secchk.fill(0)
  }
  const [secchkReplies, accrdbReplies] = replies
  const check = parseSecchkrm(
    expectReply(secchkReplies!, CP.SECCHKRM, ctx('checking credentials', codec)),
  )
  if (check.secchkcd !== 0) throw authError(check.secchkcd)
  // An SQLCARD explaining a failed ACCRDB comes in the server's own byte order.
  const accessCtx = ctx(`accessing database ${options.database}`, codec, {
    littleEndian: classIsLittleEndian(attrs.srvclsnm),
    codec: getCodec(TYPDEFOVR.sbc),
  })
  const accrdbReply = parseAccrdbrm(expectReply(accrdbReplies!, CP.ACCRDBRM, accessCtx), codec)
  return buildServerProfile(attrs, accrdbReply, codec.ccsid, options.database)
}

/** The outcome of EXCSAT and ACCSEC: server attributes and an agreed mechanism. */
interface Security {
  attrs: ServerAttributes
  /** Codec for DDM strings from here on. */
  codec: Codec
  secmec: ImplementedSecMec
  keys: EusridpwdKeyAgreement | undefined
  accepted: AccsecReply
}

async function exchangeAttributes(
  exchange: Exchange,
  options: NormalizedOptions,
  trace: (message: string) => void,
): Promise<Security> {
  const ebcdic = getCodec(DDM_DEFAULT_CCSID)
  let secmec = firstSecMec(options.securityMechanism, verifiedTls(options))
  let keys = keyAgreement(secmec)
  const accsec = (codec: Codec) =>
    buildAccsec({ secmec, rdbnam: options.database, sectkn: keys?.publicKey }, codec)
  const [excsatReplies, accsecReplies] = await exchange([
    buildExcsat(excsatRequest(options), ebcdic),
    accsec(ebcdic),
  ])
  const attrs = parseExcsatrd(
    expectReply(excsatReplies!, CP.EXCSATRD, ctx('exchanging server attributes', ebcdic)),
  )
  const codec = getCodec(negotiatedDdmCcsid(attrs.managers.get(CP.UNICODEMGR)))
  const securityCtx = ctx('negotiating security', codec)
  let accepted = parseAccsecrd(expectReply(accsecReplies!, CP.ACCSECRD, securityCtx))
  if (!accepts(accepted, secmec)) {
    secmec = fallbackSecMec(options.securityMechanism, secmec, accepted.secmec)
    trace(`server refused security mechanism; using ${secMecName(secmec)}`)
    if (secmec === SecMec.USRIDPWD && !verifiedTls(options)) {
      trace('the password is sent in clear text: use TLS to protect it')
    }
    keys = keyAgreement(secmec)
    const [retry] = await exchange([accsec(codec)])
    accepted = parseAccsecrd(expectReply(retry!, CP.ACCSECRD, securityCtx))
    // The server refused the mechanism it had just listed.
    if (!accepts(accepted, secmec)) throw secMecError([secmec], accepted.secmec)
  }
  return { attrs, codec, secmec, keys, accepted }
}

/** The EXCSAT the driver sends; INTRDBRQS connections send it too. */
export function excsatRequest(options: Pick<NormalizedOptions, 'applicationName'>): ExcsatRequest {
  return {
    extnam: options.applicationName,
    srvnam: os.hostname().slice(0, 255) || 'localhost',
    srvclsnm: 'QDB2/NODEJS',
    srvrlslv: CLIENT_PRODUCT_ID,
    managers: MANAGERS,
  }
}

/** TLS that checks the server certificate. Without the check, a password in it is not safe. */
function verifiedTls(options: NormalizedOptions): boolean {
  return options.ssl !== false && options.ssl.rejectUnauthorized !== false
}

function keyAgreement(secmec: ImplementedSecMec): EusridpwdKeyAgreement | undefined {
  return secmec === SecMec.EUSRIDPWD ? new EusridpwdKeyAgreement() : undefined
}

function ctx(
  context: string,
  codec: Codec,
  sqlcard: SqlcardOptions = { littleEndian: true, codec: getCodec(TYPDEFOVR.sbc) },
): ExpectReplyOptions {
  return { context, codec, sqlcard }
}

/** The server took `secmec`: it lists it and reports no security problem. */
function accepts(reply: AccsecReply, secmec: number): boolean {
  return (reply.secchkcd ?? 0) === 0 && reply.secmec.includes(secmec)
}

function credentials(
  { secmec, keys, accepted, codec }: Security,
  options: NormalizedOptions,
): SecchkCredentials {
  if (secmec === SecMec.USRIDPWD) return { secmec, user: options.user, password: options.password }
  if (!keys || !accepted.sectkn) throw authError(0x0b)
  const user = codec.encode(options.user)
  const password = codec.encode(options.password)
  try {
    const [encryptedUser, encryptedPassword] = keys.encrypt(accepted.sectkn, [user, password])
    return { secmec, encryptedUser: encryptedUser!, encryptedPassword: encryptedPassword! }
  } finally {
    password.fill(0)
  }
}

/** `0.1.2` to `00012`: two digits version, two digits release, one digit modification. */
function productDigits(version: string): string {
  const [v = 0, r = 0, m = 0] = version.split('.').map((n) => Number.parseInt(n, 10) || 0)
  return `${String(v % 100).padStart(2, '0')}${String(r % 100).padStart(2, '0')}${m % 10}`
}
