import { Commands } from './commands'
import { Managers } from './managers'
import { Objects } from './objects'
import { Params } from './params'
import { Replies } from './replies'

export { Commands, Managers, Objects, Params, Replies }

/**
 * Every DDM code point the driver uses, by name: `CP.EXCSAT === 0x1041`.
 * Each value is defined once, in the file for its area.
 */
export const CP = {
  ...Commands,
  ...Replies,
  ...Objects,
  ...Params,
  ...Managers,
} as const

export type CodePointName = keyof typeof CP

/**
 * Printable names for every code point, for trace output and error messages.
 * The session passes this to `registerCodePointNames()` from src/trace when
 * it starts; nothing registers it as an import side effect, because the
 * package is `sideEffects: false`.
 */
export const CODE_POINT_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(CP).map(([name, cp]) => [cp, name]),
)

/** The name of a code point, e.g. `codePointName(0x1041) === 'EXCSAT'`. */
export function codePointName(cp: number): string | undefined {
  return CODE_POINT_NAMES.get(cp)
}
