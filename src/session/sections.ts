import { Db2Error } from '../errors'
import type { PackageSection } from '../protocol/commands'

/**
 * The default dynamic SQL packages Db2 binds for its CLI and JDBC drivers
 * in collection NULLID. Names are SYS + size (S small, L large) + cursor
 * hold (H with hold, N without) + isolation (1 UR, 2 CS, 3 RS, 4 RR) + a
 * two-digit package number: SYSSH200 is the first small, held, CS package.
 */
export interface PackageSet {
  collection: string
  /** Package ids, used in order. */
  packages: readonly string[]
  /** Sections per package. */
  sectionsPerPackage: number
  consistencyToken: string
}

/**
 * Small held-cursor CS packages: three packages of 65 sections, as
 * `db2cli.lst` binds them by default (CLIPKG 3).
 */
export const DEFAULT_PACKAGES: PackageSet = {
  collection: 'NULLID',
  packages: ['SYSSH200', 'SYSSH201', 'SYSSH202'],
  sectionsPerPackage: 65,
  consistencyToken: 'SYSLVL01',
}

/**
 * Hands out package sections to statements and takes them back. A section
 * holds a prepared statement or an open cursor on the server, so two live
 * statements must never share one; a released section is reused, lowest
 * first. The pool is bounded by the packages bound on the server: when every
 * section is in use, `acquire()` throws instead of failing on the server.
 *
 * The last section is kept out of the pool for statements that hold nothing
 * on the server once answered (EXCSQLIMM): requests run one at a time, so
 * they can all share it, however many are queued.
 */
export class SectionPool {
  private readonly free: number[] = []
  private readonly used = new Set<number>()
  private next = 0
  /** Sections the pool hands out: every section but `immediate`. */
  readonly capacity: number
  /** The section for EXCSQLIMM, shared by every immediate statement. */
  readonly immediate: PackageSection

  constructor(private readonly set: PackageSet = DEFAULT_PACKAGES) {
    const total = set.packages.length * set.sectionsPerPackage
    if (total < 2) throw new RangeError('a section pool needs at least two sections')
    this.capacity = total - 1
    this.immediate = this.sectionAt(total - 1)
  }

  /** Sections currently held by statements. */
  get inUse(): number {
    return this.used.size
  }

  /** Take a free section. Throws Db2Error when all are in use. */
  acquire(): PackageSection {
    const reuse = this.free.length > 0
    const index = reuse ? this.takeLowestFree() : this.next
    if (!reuse) {
      if (this.next >= this.capacity) {
        throw new Db2Error(
          `all ${this.capacity} package sections are in use: close statements or cursors ` +
            'that are no longer needed',
        )
      }
      this.next++
    }
    this.used.add(index)
    return this.sectionAt(index)
  }

  /** Give a section back. Releasing a section that is not in use throws. */
  release(section: PackageSection): void {
    const index = this.indexOf(section)
    if (index === undefined || !this.used.delete(index)) {
      throw new Db2Error(`section ${section.packageId}/${section.section} is not in use`)
    }
    this.free.push(index)
  }

  private takeLowestFree(): number {
    let best = 0
    for (let i = 1; i < this.free.length; i++) if (this.free[i]! < this.free[best]!) best = i
    return this.free.splice(best, 1)[0]!
  }

  private sectionAt(index: number): PackageSection {
    const { set } = this
    return {
      collection: set.collection,
      packageId: set.packages[Math.floor(index / set.sectionsPerPackage)]!,
      consistencyToken: set.consistencyToken,
      section: (index % set.sectionsPerPackage) + 1,
    }
  }

  private indexOf(section: PackageSection): number | undefined {
    const pkg = this.set.packages.indexOf(section.packageId)
    if (pkg < 0 || section.collection !== this.set.collection) return undefined
    if (section.section < 1 || section.section > this.set.sectionsPerPackage) return undefined
    const index = pkg * this.set.sectionsPerPackage + section.section - 1
    return index < this.capacity ? index : undefined
  }
}
