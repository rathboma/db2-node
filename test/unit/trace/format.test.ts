import { describe, expect, it } from 'vitest'
import { formatDss, registerCodePointNames } from '../../../src/trace'
import { ddm, dss, hex } from '../../helpers/ddm-build'

registerCodePointNames({ 0x1041: 'EXCSAT', 0x115e: 'EXTNAM', 0x11a0: 'USRID', 0x11a2: 'SECMEC' })

describe('formatDss', () => {
  it('annotates frames and objects with code point names', () => {
    const buf = dss(ddm(0x1041, ddm(0x115e, Buffer.from('app'))), { chained: true })
    expect(formatDss(buf)).toEqual([
      'RQSDSS corr=1 chained len=17 @0000',
      "  EXCSAT (X'1041') len=11 @0006",
      "    EXTNAM (X'115E') len=7 @000a  61 70 70  |app|",
    ])
  })

  it('falls back to bare code points for unknown names', () => {
    expect(formatDss(dss(ddm(0x7777)))[1]).toBe("  X'7777' len=4 @0006")
  })

  it('masks PASSWORD inside SECCHK', () => {
    const secret = Buffer.from('hunter2')
    const buf = dss(
      ddm(
        0x106e,
        ddm(0x11a2, hex('0003')),
        ddm(0x11a0, Buffer.from('db2inst1')),
        ddm(0x11a1, secret),
      ),
    )
    const text = formatDss(buf).join('\n')
    expect(text).toContain("PASSWORD (X'11A1') len=11 @001c  [masked 7 bytes]")
    expect(text).toContain('db2inst1')
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('68 75 6e')
  })

  it('masks SECTKN anywhere', () => {
    const text = formatDss(dss(ddm(0x14ac, ddm(0x11dc, Buffer.from('token!!'))), { type: 2 }))
    expect(text.join('\n')).toContain('SECTKN')
    expect(text.join('\n')).toContain('[masked 7 bytes]')
    expect(text.join('\n')).not.toContain('token')
  })

  it('masks a whole security command it cannot parse', () => {
    const text = formatDss(dss(ddm(0x106e, Buffer.from('hunter2')))).join('\n')
    expect(text).toContain('[masked 7 bytes]')
    expect(text).not.toContain('hunter2')
  })

  it('elides long data', () => {
    const line = formatDss(dss(ddm(0x2414, Buffer.alloc(100, 0x41))), { maxDataBytes: 4 })[1]
    expect(line).toContain('41 41 41 41 ... +96 bytes  |AAAA|')
  })

  it('hides bytes that do not start with a DSS header', () => {
    expect(formatDss(hex('0102'))).toEqual([
      'DSS type=0 corr=0 len=2 @0000 !! not a DSS header',
      '  raw 2 bytes [not shown]',
    ])
  })

  it('does not walk encrypted object DSS payloads', () => {
    expect(formatDss(dss(ddm(0x2414, Buffer.from('abc')), { type: 4 }))).toEqual([
      'ENCOBJDSS corr=1 len=13 @0000',
      '  encrypted 7 bytes',
    ])
  })
})

describe('formatDss never leaks a password', () => {
  const secchk = dss(
    ddm(
      0x106e,
      ddm(0x11a2, hex('0003')),
      ddm(0x11a0, Buffer.from('db2inst1')),
      ddm(0x11a1, Buffer.from('hunter2SECRET')),
    ),
  )
  const leaks = (buf: Uint8Array) => /hunter|SECRET|ECRET|68 75 6e/.test(formatDss(buf).join('\n'))

  it('when the frame is cut at any byte', () => {
    for (let cut = 1; cut < secchk.length; cut++) {
      expect(leaks(secchk.subarray(0, cut)), `head cut at ${cut}`).toBe(false)
      expect(leaks(secchk.subarray(cut)), `tail from ${cut}`).toBe(false)
    }
  })

  it('when the DSS has trailing junk', () => {
    const junk = Buffer.concat([secchk, hex('00')])
    junk.writeUInt16BE(junk.length, 0)
    expect(leaks(junk)).toBe(false)
  })

  it('when a sibling has an extended length that swallows the password', () => {
    const swallow = Buffer.concat([
      hex('8004 11a0'),
      Buffer.from('db2inst1'),
      ddm(0x11a1, Buffer.from('hunter2')),
    ])
    expect(leaks(dss(ddm(0x106e, swallow)))).toBe(false)
  })
})
