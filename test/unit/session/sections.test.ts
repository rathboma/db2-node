import { describe, expect, it } from 'vitest'
import { Db2Error } from '../../../src/errors'
import {
  DEFAULT_PACKAGES,
  SectionPool,
  ZOS_PACKAGES,
  packagesFor,
  packagesIn,
} from '../../../src/session'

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

describe('SectionPool isolation', () => {
  it('names packages with the isolation digit and keeps a section in its package', () => {
    const pool = new SectionPool(small)
    expect(pool.isolation).toBe('CS')
    const cs = pool.acquire()
    pool.isolation = 'UR'
    const ur = pool.acquire()
    expect([cs.packageId, ur.packageId]).toEqual(['SYSSH200', 'SYSSH100'])
    expect(ur.section).toBe(2)
    expect(pool.immediate.packageId).toBe('SYSSH101')
    pool.isolation = 'RR'
    expect(pool.immediate.packageId).toBe('SYSSH401')
    pool.isolation = 'RS'
    expect(pool.acquire().packageId).toBe('SYSSH300')
    // Released at any level: the section number becomes free again.
    pool.release(cs)
    pool.release(ur)
    expect(pool.inUse).toBe(1)
    expect(pool.acquire()).toMatchObject({ packageId: 'SYSSH300', section: 1 })
  })

  it('refuses an unknown isolation level', () => {
    const pool = new SectionPool(small)
    expect(() => (pool.isolation = 'NC' as never)).toThrow(RangeError)
    expect(pool.isolation).toBe('CS')
  })

  it('refuses a section from a package it does not know at any level', () => {
    const pool = new SectionPool(small)
    const s = pool.acquire()
    expect(() => pool.release({ ...s, packageId: 'SYSSH500' })).toThrow(/not in use/)
    expect(() => pool.release({ ...s, packageId: 'SYSLH200' })).toThrow(/not in use/)
    pool.release({ ...s, packageId: 'SYSSH400' })
    expect(pool.inUse).toBe(0)
  })
})

describe('packagesIn', () => {
  it('uses the default packages in another collection', () => {
    const pool = new SectionPool(packagesIn('DRDA1'))
    expect(pool.acquire()).toMatchObject({
      collection: 'DRDA1',
      packageId: 'SYSSH200',
      consistencyToken: 'SYSLVL01',
    })
  })
})

describe('packagesFor', () => {
  it('uses the large SYSLH packages on z/OS and SYSSH elsewhere', () => {
    expect(packagesFor('ZOS')).toBe(ZOS_PACKAGES)
    expect(packagesFor('LUW')).toBe(DEFAULT_PACKAGES)
    expect(packagesFor('IBMI')).toBe(DEFAULT_PACKAGES)
    expect(packagesFor('ZOS', 'DSNCOLL')).toMatchObject({
      collection: 'DSNCOLL',
      packages: ZOS_PACKAGES.packages,
    })
    expect(packagesFor('ZOS', undefined, false)).toBe(DEFAULT_PACKAGES)
    expect(packagesFor('LUW', undefined, true)).toBe(ZOS_PACKAGES)
    expect(new SectionPool(ZOS_PACKAGES).capacity).toBe(3 * 385 - 1)
  })
})
