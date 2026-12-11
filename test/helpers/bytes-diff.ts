import { formatDss, hexDump } from '../../src/trace'

const CONTEXT = 32

/**
 * Explain how two buffers differ, or return undefined if they are equal.
 * Shows the first differing offset, a hex window around it, and both
 * buffers annotated with DSS/DDM structure and code point names.
 */
export function bytesDiff(actual: Uint8Array, expected: Uint8Array): string | undefined {
  const at = firstDifference(actual, expected)
  if (at === undefined) return undefined

  const start = Math.max(0, at - (at % 16) - 16)
  const window = (b: Uint8Array) =>
    hexDump(b.subarray(start, start + CONTEXT + 16), { baseOffset: start })
  const out = [
    `bytes differ at offset ${at} (0x${at.toString(16)}): ` +
      `actual ${byteAt(actual, at)}, expected ${byteAt(expected, at)}; ` +
      `lengths actual ${actual.length}, expected ${expected.length}`,
    '',
    'actual:',
    ...window(actual).map(indent),
    'expected:',
    ...window(expected).map(indent),
    '',
    ...structureDiff(formatDss(actual), formatDss(expected)),
  ]
  return out.join('\n')
}

function firstDifference(a: Uint8Array, b: Uint8Array): number | undefined {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i
  return a.length === b.length ? undefined : n
}

function byteAt(b: Uint8Array, i: number): string {
  return i < b.length ? `0x${b[i]!.toString(16).padStart(2, '0')}` : '<end>'
}

/** LCS line diff of the annotated structure: `-` expected only, `+` actual only. */
function structureDiff(actual: string[], expected: string[]): string[] {
  const n = expected.length
  const m = actual.length
  // lcs[i][j] = length of the longest common subsequence of expected[i..] and actual[j..]
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] =
        expected[i] === actual[j]
          ? lcs[i + 1]![j + 1]! + 1
          : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
    }
  }
  const out = ['structure (- expected, + actual):']
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && expected[i] === actual[j]) {
      out.push(`  ${expected[i++]}`)
      j++
    } else if (j < m && (i === n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      out.push(`+ ${actual[j++]}`)
    } else {
      out.push(`- ${expected[i++]}`)
    }
  }
  return out
}

function indent(line: string): string {
  return `  ${line}`
}
