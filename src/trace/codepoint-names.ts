import { formatCodePoint } from './hex'
import { SECRET_NAMES } from './secrets'

/**
 * Code point names used to annotate trace output and test diffs.
 *
 * Trace sits below every other layer, so it cannot import the DDM code point
 * registry. The registry registers its names here instead (see
 * `registerCodePointNames`), and trace falls back to `X'....'` for anything
 * it does not know.
 */
const names = new Map<number, string>(
  Object.entries(SECRET_NAMES).map(([cp, name]) => [Number(cp), name]),
)

/** Add or replace names, e.g. `registerCodePointNames({ 0x1041: 'EXCSAT' })`. */
export function registerCodePointNames(
  entries: Record<number, string> | ReadonlyMap<number, string>,
): void {
  const iter = entries instanceof Map ? entries : Object.entries(entries)
  for (const [cp, name] of iter) names.set(Number(cp), name)
}

/** The registered name for a code point, or undefined. */
export function lookupCodePointName(cp: number): string | undefined {
  return names.get(cp)
}

/** `EXCSAT (X'1041')` if the name is known, otherwise `X'1041'`. */
export function describeCodePoint(cp: number): string {
  const name = names.get(cp)
  return name ? `${name} (${formatCodePoint(cp)})` : formatCodePoint(cp)
}
