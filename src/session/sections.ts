import { Db2Error } from '../errors'
import type { PackageSection } from '../protocol/commands'

/** Db2 isolation levels: uncommitted read, cursor stability, read stability, repeatable read. */
export type IsolationLevel = 'UR' | 'CS' | 'RS' | 'RR'

export const ISOLATION_LEVELS: readonly IsolationLevel[] = ['UR', 'CS', 'RS', 'RR']

/** Throws RangeError unless `level` is UR, CS, RS or RR. */
export function checkIsolation(level: unknown): IsolationLevel {
  if (!ISOLATION_LEVELS.includes(level as IsolationLevel)) {
    throw new RangeError(`isolation must be one of ${ISOLATION_LEVELS.join(', ')}`)
  }
  return level as IsolationLevel
}

/** The isolation digit in a NULLID package name: SYSSH100 is UR, SYSSH200 CS, ... */
const ISOLATION_DIGIT: Record<IsolationLevel, string> = { UR: '1', CS: '2', RS: '3', RR: '4' }

/** Position of the isolation digit in a package name (`SYSSH200`). */
const DIGIT_AT = 5

/**
 * The default dynamic SQL packages Db2 binds for its CLI and JDBC drivers
 * in collection NULLID. Names are SYS + size (S small, L large) + cursor
 * hold (H with hold, N without) + isolation (1 UR, 2 CS, 3 RS, 4 RR) + a
 * two-digit package number: SYSSH200 is the first small, held, CS package.
 */
export interface PackageSet {
  collection: string
  /**
   * Package ids at cursor stability, used in order. The sixth character is
   * replaced with the isolation digit for the other levels.
   */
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
 * Large held-cursor CS packages of 385 sections, for Db2 for z/OS. IBM's
 * JDBC driver uses SYSLH2xx there (its DB2Binder binds large packages only),
 * and runs immediate statements in the last section, 385. Sites that ran
 * the CLI bind (`ddcsmvs.lst`) have them too unless CLIPKG was 0. Seen in
 * black-box runs; see rathboma/DB2-IBM-zos-dev-emulator research/jdbc-jcc.md.
 */
export const ZOS_PACKAGES: PackageSet = {
  collection: 'NULLID',
  packages: ['SYSLH200', 'SYSLH201', 'SYSLH202'],
  sectionsPerPackage: 385,
  consistencyToken: 'SYSLVL01',
}

/** The default packages in another collection (CLI `CURRENTPACKAGESET`). */
export function packagesIn(collection: string, base: PackageSet = DEFAULT_PACKAGES): PackageSet {
  return { ...base, collection }
}

/**
 * The packages for a server: large ones on Db2 for z/OS, small ones on LUW
 * and IBM i (as IBM's drivers choose) unless `large` says otherwise, in
 * `collection` when one is given.
 */
export function packagesFor(product: string, collection?: string, large?: boolean): PackageSet {
  const base = (large ?? product === 'ZOS') ? ZOS_PACKAGES : DEFAULT_PACKAGES
  return collection ? packagesIn(collection, base) : base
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
 *
 * Isolation is chosen by package: Db2 binds the same packages once per
 * isolation level (SYSSH100 UR, SYSSH200 CS, SYSSH300 RS, SYSSH400 RR).
 * A section is handed out in the package of the current `isolation` and
 * keeps it, so a prepared statement runs at the level it was prepared at.
 * Section numbers are shared across levels: one number is never held in two
 * packages at once.
 */
export class SectionPool {
  private readonly free: number[] = []
  private readonly used = new Set<number>()
  private next = 0
  private level: IsolationLevel = 'CS'
  /** Sections the pool hands out: every section but `immediate`. */
  readonly capacity: number

  constructor(private readonly set: PackageSet = DEFAULT_PACKAGES) {
    const total = set.packages.length * set.sectionsPerPackage
    if (total < 2) throw new RangeError('a section pool needs at least two sections')
    for (const id of set.packages) {
      if (id.length <= DIGIT_AT) throw new RangeError(`package id ${id} has no isolation digit`)
    }
    this.capacity = total - 1
  }

  /** Isolation of the sections handed out from now on. Default CS. */
  get isolation(): IsolationLevel {
    return this.level
  }

  set isolation(level: IsolationLevel) {
    this.level = checkIsolation(level)
  }

  /** The section for EXCSQLIMM at the current isolation, shared by every immediate statement. */
  get immediate(): PackageSection {
    return this.sectionAt(this.capacity)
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
      packageId: withIsolation(
        set.packages[Math.floor(index / set.sectionsPerPackage)]!,
        this.level,
      ),
      consistencyToken: set.consistencyToken,
      section: (index % set.sectionsPerPackage) + 1,
    }
  }

  private indexOf(section: PackageSection): number | undefined {
    const pkg = this.set.packages.findIndex(
      (id) => withIsolation(id, isolationOf(section.packageId)) === section.packageId,
    )
    if (pkg < 0 || section.collection !== this.set.collection) return undefined
    if (section.section < 1 || section.section > this.set.sectionsPerPackage) return undefined
    const index = pkg * this.set.sectionsPerPackage + section.section - 1
    return index < this.capacity ? index : undefined
  }
}

function withIsolation(packageId: string, level: IsolationLevel | undefined): string {
  if (!level) return packageId
  return packageId.slice(0, DIGIT_AT) + ISOLATION_DIGIT[level] + packageId.slice(DIGIT_AT + 1)
}

function isolationOf(packageId: string): IsolationLevel | undefined {
  const digit = packageId[DIGIT_AT]
  return ISOLATION_LEVELS.find((level) => ISOLATION_DIGIT[level] === digit)
}
