import { describe, expect, it } from 'vitest'
import { Db2Error } from '../../../src/errors'
import { DEFAULT_PACKAGES, SectionPool } from '../../../src/session'

const small = { ...DEFAULT_PACKAGES, packages: ['SYSSH200', 'SYSSH201'], sectionsPerPackage: 3 }

describe('SectionPool', () => {
  it('hands out sections package by package', () => {
    const pool = new SectionPool(small)
    expect(pool.capacity).toBe(5)
    const got = [pool.acquire(), pool.acquire(), pool.acquire(), pool.acquire()]
    expect(got.map((s) => `${s.packageId}/${s.section}`)).toEqual([
      'SYSSH200/1',
      'SYSSH200/2',
      'SYSSH200/3',
      'SYSSH201/1',
    ])
    expect(pool.immediate).toMatchObject({ packageId: 'SYSSH201', section: 3 })
    expect(got[0]).toMatchObject({ collection: 'NULLID', consistencyToken: 'SYSLVL01' })
    expect(pool.inUse).toBe(4)
  })

  it('reuses the lowest released section first', () => {
    const pool = new SectionPool(small)
    const [a, b, c] = [pool.acquire(), pool.acquire(), pool.acquire()]
    pool.release(c)
    pool.release(a)
    expect(pool.acquire()).toEqual(a)
    expect(pool.acquire()).toEqual(c)
    pool.release(b)
    expect(pool.inUse).toBe(2)
  })

  it('fails clearly when every section is in use', () => {
    const pool = new SectionPool(small)
    for (let i = 0; i < 5; i++) pool.acquire()
    expect(() => pool.acquire()).toThrow(Db2Error)
    expect(() => pool.acquire()).toThrow(/all 5 package sections are in use/)
    expect(() => pool.release(pool.immediate)).toThrow(/not in use/)
  })

  it('does not leak over many statements', () => {
    const pool = new SectionPool()
    for (let i = 0; i < 1000; i++) pool.release(pool.acquire())
    expect(pool.inUse).toBe(0)
    expect(pool.acquire().section).toBe(1)
  })

  it('refuses a section it did not hand out, or one released twice', () => {
    const pool = new SectionPool(small)
    const s = pool.acquire()
    pool.release(s)
    expect(() => pool.release(s)).toThrow(/not in use/)
    expect(() => pool.release({ ...s, packageId: 'OTHER' })).toThrow(/not in use/)
  })

  it('has 194 pooled sections and one for immediate statements by default', () => {
    expect(new SectionPool().capacity).toBe(194)
    expect(new SectionPool().immediate).toMatchObject({ packageId: 'SYSSH202', section: 65 })
  })
})
