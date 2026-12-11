import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTracer, traceFromEnv } from '../../../src/trace'
import { ddm, dss } from '../../helpers/ddm-build'

describe('traceFromEnv', () => {
  it.each([
    ['1', true],
    ['true', true],
    ['yes', true],
    ['0', false],
    ['false', false],
    ['off', false],
    ['', false],
    [undefined, false],
  ])('BETTER_DB2_TRACE=%s -> %s', (value, expected) => {
    expect(traceFromEnv({ BETTER_DB2_TRACE: value })).toBe(expected)
  })
})

describe('createTracer', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is a no-op when disabled', () => {
    const tracer = createTracer(undefined, {})
    expect(tracer.enabled).toBe(false)
    expect(() => tracer.bytes('send', Buffer.alloc(3))).not.toThrow()
  })

  it('sends annotated lines to a sink function', () => {
    const lines: string[] = []
    const tracer = createTracer((l) => lines.push(l), {})
    tracer.event('connect localhost:50000')
    tracer.bytes('send', dss(ddm(0x1041)))
    tracer.bytes('recv', dss(ddm(0x1443), { type: 2 }))
    expect(lines).toEqual([
      'better-db2 #1 -- connect localhost:50000',
      'better-db2 #2 >> send 10 bytes',
      '  RQSDSS corr=1 len=10 @0000',
      "    X'1041' len=4 @0006",
      'better-db2 #3 << recv 10 bytes',
      '  RPYDSS corr=1 len=10 @0000',
      "    X'1443' len=4 @0006",
    ])
  })

  it('logs to stderr when BETTER_DB2_TRACE is set', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    createTracer(undefined, { BETTER_DB2_TRACE: '1' }).event('hello')
    expect(write).toHaveBeenCalledWith('better-db2 #1 -- hello\n')
  })

  it('lets trace: false override the environment', () => {
    expect(createTracer(false, { BETTER_DB2_TRACE: '1' }).enabled).toBe(false)
  })
})
