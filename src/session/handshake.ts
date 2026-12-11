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
  encAlgName,
  secMecName,
  buildAccrdb,
  buildAccsec,
  buildExcsat,
  buildSecchk,
  expectReply,
  parseAccrdbrm,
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
import {
  EusridpwdKeyAgreement,
  accepts,
  nextProposal,
  proposals,
  readAccsecReply,
  sendsEncalg,
} from './auth'
import type { Proposal } from './auth'
import { newCorrelationToken } from './correlation-token'
import type { NormalizedOptions } from './options'
import { buildServerProfile, classIsLittleEndian } from './server-profile'
import type { ServerProfile } from './server-profile'
import { VERSION } from '../version'
import { REQUESTER_DATA } from './requester'
import { connectSqlcaCodec } from './sqlca-codec'

/** Sends commands as one request chain and returns each command's reply objects. */
export type Exchange = (commands: Buffer[]) => Promise<DdmObject[][]>

/** Client product id sent in ACCRDB: `DNC` plus version digits `vvrrm`. */
export const CLIENT_PRODUCT_ID = `DNC${productDigits(VERSION)}`
const TYPDEFNAM = REQUESTER_DATA.typdefnam
const TYPDEFOVR = REQUESTER_DATA.ccsids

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
  // An SQLCARD explaining a failed ACCRDB comes in the server's own byte
  // order and CCSID, which it has not named yet: both are guessed.
  const accessCtx = ctx(`accessing database ${options.database}`, codec, {
    littleEndian: classIsLittleEndian(attrs.srvclsnm),
    codec: connectSqlcaCodec(attrs.srvclsnm),
  })
  const accrdbReply = parseAccrdbrm(expectReply(accrdbReplies!, CP.ACCRDBRM, accessCtx), codec)
  return buildServerProfile(attrs, accrdbReply, codec.ccsid, options.database)
}

/** The outcome of EXCSAT and ACCSEC: server attributes and an agreed mechanism. */
interface Security {
  attrs: ServerAttributes
  /** Codec for DDM strings from here on. */
  codec: Codec
  proposal: Proposal
  keys: EusridpwdKeyAgreement | undefined
  accepted: AccsecReply
}

async function exchangeAttributes(
  exchange: Exchange,
  options: NormalizedOptions,
  trace: (message: string) => void,
): Promise<Security> {
  const ebcdic = getCodec(DDM_DEFAULT_CCSID)
  const candidates = proposals(options, verifiedTls(options))
  let proposal = candidates[0]!
  let keys = keyAgreement(proposal)
  const accsec = (codec: Codec) =>
    buildAccsec(
      {
        secmec: proposal.secmec,
        rdbnam: options.database,
        sectkn: keys?.publicKey,
        // DES is what a server assumes without ENCALG, and older servers may not know it.
        encalg:
          proposal.secmec === SecMec.EUSRIDPWD && sendsEncalg(proposal)
            ? proposal.encalg
            : undefined,
      },
      codec,
    )
  const [excsatReplies, accsecReplies] = await exchange([
    buildExcsat(excsatRequest(options), ebcdic),
    accsec(ebcdic),
  ])
  const attrs = parseExcsatrd(
    expectReply(excsatReplies!, CP.EXCSATRD, ctx('exchanging server attributes', ebcdic)),
  )
  const codec = getCodec(negotiatedDdmCcsid(attrs.managers.get(CP.UNICODEMGR)))
  const securityCtx = ctx('negotiating security', codec)
  const read = (replies: DdmObject[]) => readAccsecReply(replies, proposal, candidates, securityCtx)
  let accepted = read(accsecReplies!)
  // Each refusal moves to a proposal not tried yet, so this ends.
  const tried = [proposal]
  while (!accepts(accepted, proposal)) {
    proposal = nextProposal(candidates, tried, accepted)
    tried.push(proposal)
    trace(`server refused the security mechanism or cipher; using ${describe(proposal)}`)
    if (proposal.secmec === SecMec.USRIDPWD && !verifiedTls(options)) {
      trace('the password is sent in clear text: use TLS to protect it')
    }
    keys = keyAgreement(proposal)
    const [retry] = await exchange([accsec(codec)])
    accepted = read(retry!)
  }
  return { attrs, codec, proposal, keys, accepted }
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

function keyAgreement(proposal: Proposal): EusridpwdKeyAgreement | undefined {
  return proposal.secmec === SecMec.EUSRIDPWD
    ? new EusridpwdKeyAgreement(proposal.encalg)
    : undefined
}

/** `EUSRIDPWD (9) with AES (2)`, for the trace. */
function describe(proposal: Proposal): string {
  const name = secMecName(proposal.secmec)
  return proposal.secmec === SecMec.EUSRIDPWD ? `${name} with ${encAlgName(proposal.encalg)}` : name
}

function ctx(
  context: string,
  codec: Codec,
  sqlcard: SqlcardOptions = { littleEndian: true, codec: getCodec(TYPDEFOVR.sbc) },
): ExpectReplyOptions {
  return { context, codec, sqlcard }
}

function credentials(
  { proposal, keys, accepted, codec }: Security,
  options: NormalizedOptions,
): SecchkCredentials {
  const { secmec } = proposal
  if (secmec === SecMec.USRIDPWD) return { secmec, user: options.user, password: options.password }
  if (!keys || !accepted.sectkn) throw authError(0x0b)
  const user = codec.encode(options.user)
  const password = codec.encode(options.password)
  try {
    const [encryptedUser, encryptedPassword] = keys.encrypt(accepted.sectkn, [user, password])
    return { secmec, encryptedUser: encryptedUser!, encryptedPassword: encryptedPassword! }
  } finally {
    user.fill(0)
    password.fill(0)
  }
}

/** `0.1.2` to `00012`: two digits version, two digits release, one digit modification. */
function productDigits(version: string): string {
  const [v = 0, r = 0, m = 0] = version.split('.').map((n) => Number.parseInt(n, 10) || 0)
  return `${String(v % 100).padStart(2, '0')}${String(r % 100).padStart(2, '0')}${m % 10}`
}
