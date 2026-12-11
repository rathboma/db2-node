import { describe, expect, it } from 'vitest'
import { walkDss } from '../../../src/trace'
import { ddm, dss, hex } from '../../helpers/ddm-build'

describe('walkDss', () => {
  it('reads header fields and nested parameters', () => {
    const buf = dss(ddm(0x1041, ddm(0x115e, Buffer.from('abc'))), {
      correlationId: 7,
      chained: true,
    })
    const [frame] = walkDss(buf)
    expect(frame).toMatchObject({ type: 1, correlationId: 7, chained: true, length: buf.length })
    expect(frame!.objects[0]!.codePoint).toBe(0x1041)
    expect(frame!.objects[0]!.children![0]).toMatchObject({ codePoint: 0x115e, offset: 10 })
  })

  it('walks several frames in one buffer', () => {
    const buf = Buffer.concat([
      dss(ddm(0x1041), { correlationId: 1 }),
      dss(ddm(0x106d), { correlationId: 2 }),
    ])
    expect(walkDss(buf).map((f) => f.correlationId)).toEqual([1, 2])
  })

  it('keeps non-object data as a leaf', () => {
    const [frame] = walkDss(dss(ddm(0x1404, hex('14030007 24070007'))))
    expect(frame!.objects[0]!.children).toBeUndefined()
    expect(frame!.objects[0]!.data).toEqual(hex('14030007 24070007'))
  })

  it('reads extended-length objects', () => {
    // LL = 0x8008: 4 bytes of extended length follow the code point
    const obj = Buffer.concat([hex('8008 146a 0000 0003'), Buffer.from('xyz')])
    const [frame] = walkDss(dss(obj))
    expect(frame!.objects[0]).toMatchObject({ codePoint: 0x146a, length: 11 })
    expect(Buffer.from(frame!.objects[0]!.data).toString()).toBe('xyz')
  })

  it.each([
    ['8008', '00000003'],
    ['800a', '000000000003'],
    ['800c', '0000000000000003'],
  ])('reads extended length %s', (ll, len) => {
    const [frame] = walkDss(dss(Buffer.concat([hex(`${ll} 146a ${len}`), Buffer.from('xyz')])))
    expect(Buffer.from(frame!.objects[0]!.data).toString()).toBe('xyz')
  })

  it('treats X8004 as data to the end and an explicit 0 as empty', () => {
    const [streamed] = walkDss(dss(Buffer.concat([hex('8004 146a'), Buffer.from('rest')])))
    expect(Buffer.from(streamed!.objects[0]!.data).toString()).toBe('rest')
    const [empty] = walkDss(dss(Buffer.concat([hex('8008 146a 00000000'), ddm(0x1149)])))
    expect(empty!.objects.map((o) => o.codePoint)).toEqual([0x146a, 0x1149])
    expect(empty!.objects[0]!.data.length).toBe(0)
  })

  it('rejects invalid extended length sizes', () => {
    const [frame] = walkDss(dss(Buffer.concat([hex('8005 146a 03'), Buffer.from('xyz')])))
    expect(frame).toMatchObject({ error: 'payload is not DDM objects', objects: [] })
  })

  it('joins continuation segments', () => {
    const object = ddm(0x241b, Buffer.alloc(20, 0x41))
    const first = object.subarray(0, 10)
    const second = object.subarray(10)
    const head = Buffer.alloc(6)
    head.writeUInt16BE(0x8000 | (first.length + 6), 0)
    head[2] = 0xd0
    head[3] = 0x03
    head.writeUInt16BE(1, 4)
    const cont = Buffer.alloc(2)
    cont.writeUInt16BE(second.length + 2, 0)
    const buf = Buffer.concat([head, first, cont, second])
    const [frame] = walkDss(buf)
    expect(frame).toMatchObject({ segmented: true, length: buf.length, type: 3 })
    expect(frame!.objects[0]!.data.length).toBe(20)
  })

  it('reports truncated frames and garbage without throwing', () => {
    const full = dss(ddm(0x1041, Buffer.from('abcdef')))
    expect(walkDss(full.subarray(0, 8))[0]!.error).toBe('truncated DSS')
    expect(walkDss(hex('01 02 03'))[0]).toMatchObject({ error: 'not a DSS header' })
  })

  it('never throws on random input', () => {
    let seed = 42
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256
    for (let i = 0; i < 2000; i++) {
      const buf = Buffer.from(Array.from({ length: rand() % 80 }, rand))
      if (buf.length > 2 && i % 2 === 0) buf[2] = 0xd0
      expect(() => walkDss(buf)).not.toThrow()
    }
  })
})
