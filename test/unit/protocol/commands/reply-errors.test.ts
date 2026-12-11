import { describe, expect, it } from 'vitest'
import { getCodec } from '../../../../src/encoding'
import { Db2AuthenticationError, Db2ProtocolError, Db2ReplyError } from '../../../../src/errors'
import {
  authError,
  expectReply,
  parseReplyMessage,
  replyError,
} from '../../../../src/protocol/commands'
import { CP, readDdmObject } from '../../../../src/protocol/ddm'
import { ddm, hex } from '../../../helpers/ddm-build'

const ebcdic = getCodec(500)
const one = (bytes: Buffer) => readDdmObject(bytes, 0)
const options = {
  context: 'testing',
  codec: ebcdic,
  sqlcard: { littleEndian: true, codec: getCodec(1208) },
}
const svrcod = (n: number) => ddm(CP.SVRCOD, Buffer.from([0, n]))

describe('reply errors', () => {
  it('parse the common reply message parameters', () => {
    const rm = one(
      ddm(
        CP.SYNTAXRM,
        svrcod(8),
        ddm(CP.SYNERRCD, hex('14')),
        ddm(CP.CODPNT, hex('2110')),
        ddm(CP.SRVDGN, ebcdic.encode('ERROR MSG = Parser')),
      ),
    )
    expect(parseReplyMessage(rm, ebcdic)).toMatchObject({
      name: 'SYNTAXRM',
      svrcod: 8,
      synerrcd: 0x14,
      codpnt: CP.RDBNAM,
      srvdgn: 'ERROR MSG = Parser',
    })
  })

  it('turn reply messages into Db2ReplyError with details', () => {
    const rm = parseReplyMessage(
      one(ddm(CP.SYNTAXRM, svrcod(8), ddm(CP.SYNERRCD, hex('14')), ddm(CP.CODPNT, hex('2110')))),
      ebcdic,
    )
    const err = replyError(rm, 'connecting')
    expect(err).toBeInstanceOf(Db2ReplyError)
    expect(err.message).toBe(
      "connecting: data stream syntax error (about RDBNAM, SYNERRCD X'14') [SYNTAXRM]",
    )
  })

  it('name the database and carry the SQLCA', () => {
    const rm = parseReplyMessage(
      one(ddm(CP.RDBAFLRM, svrcod(8), ddm(CP.RDBNAM, ebcdic.encode('TESTDB  ')))),
      ebcdic,
    )
    const err = replyError(rm, 'accessing', {
      sqlcode: -1035,
      sqlstate: '57019',
    } as never) as Db2ReplyError
    expect(err.message).toBe(
      'accessing: database TESTDB access failed (SQLCODE -1035, SQLSTATE 57019) [RDBAFLRM]',
    )
    expect(err).toMatchObject({ sqlcode: -1035, sqlstate: '57019', severity: 8 })
  })

  it('map security check codes to authentication errors', () => {
    expect(authError(0x0e)).toMatchObject({ code: 'PASSWORD_EXPIRED', secchkcd: 0x0e })
    expect(authError(0x14)).toMatchObject({ code: 'USER_REVOKED' })
    expect(authError(0x99)).toMatchObject({ code: 'AUTH_FAILED' })
    const rm = parseReplyMessage(
      one(ddm(CP.SECCHKRM, svrcod(8), ddm(CP.SECCHKCD, hex('0f')))),
      ebcdic,
    )
    expect(replyError(rm, 'x')).toBeInstanceOf(Db2AuthenticationError)
  })
})

describe('expectReply', () => {
  it('returns the expected reply', () => {
    const ok = one(ddm(CP.ACCSECRD, ddm(CP.SECMEC, hex('0003'))))
    expect(expectReply([ok], CP.ACCSECRD, options)).toBe(ok)
  })

  it('throws the error a reply message reports, even next to the expected reply', () => {
    const rm = one(ddm(CP.RDBNFNRM, svrcod(8)))
    expect(() => expectReply([rm], CP.ACCSECRD, options)).toThrow(Db2ReplyError)
  })

  it('ignores warnings', () => {
    const warn = one(ddm(CP.CMDCHKRM, svrcod(4)))
    const ok = one(ddm(CP.ACCSECRD))
    expect(expectReply([warn, ok], CP.ACCSECRD, options)).toBe(ok)
  })

  it('throws a protocol error when the reply is missing', () => {
    expect(() => expectReply([], CP.ACCSECRD, options)).toThrow(Db2ProtocolError)
    expect(() => expectReply([one(ddm(CP.EXCSATRD))], CP.ACCSECRD, options)).toThrow(/got EXCSATRD/)
  })
})
