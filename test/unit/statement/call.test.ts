import { describe, expect, it } from 'vitest'
import { looksLikeCall } from '../../../src/statement'

describe('looksLikeCall', () => {
  it('spots CALL after whitespace and comments', () => {
    expect(looksLikeCall('CALL P()')).toBe(true)
    expect(looksLikeCall('  -- note\n/* x */ call s.p(?)')).toBe(true)
    expect(looksLikeCall('CALLS')).toBe(false)
    expect(looksLikeCall("SELECT 'CALL' FROM T")).toBe(false)
  })
})
