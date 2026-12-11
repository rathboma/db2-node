// Layer numbers for the architecture in DEVELOPMENT.md#architecture.
// Imports only go down the stack: a file may import from its own layer or any
// lower one, never a higher one. Paths are relative to src/ without file
// extensions; the longest matching path wins. Every file in src/ must match.
export const LAYERS = [
  { path: 'errors', layer: 0, name: 'errors (shared)' },
  { path: 'trace', layer: 0, name: 'trace (shared)' },
  { path: 'version', layer: 0, name: 'version (shared)' },
  { path: 'transport', layer: 1, name: 'transport' },
  { path: 'encoding', layer: 2, name: 'codecs' },
  { path: 'types', layer: 2, name: 'codecs' },
  { path: 'protocol', layer: 2, name: 'codecs' },
  { path: 'protocol/commands', layer: 3, name: 'commands' },
  { path: 'session', layer: 4, name: 'session' },
  { path: 'statement', layer: 5, name: 'statements' },
  { path: 'client', layer: 6, name: 'public API' },
  { path: 'index', layer: 6, name: 'public API' },
]

/**
 * Layer for a module path relative to src/, e.g. `protocol/dss/header.ts`,
 * `session` (a directory index) or `..` resolved to `` (src/index.ts).
 */
export function layerOf(relPath) {
  const p = normalize(relPath)
  let best
  for (const entry of LAYERS) {
    const hit = p === entry.path || p.startsWith(`${entry.path}/`)
    if (hit && (!best || entry.path.length > best.path.length)) best = entry
  }
  return best
}

function normalize(relPath) {
  let p = relPath.replace(/\.(d\.ts|ts|mts|cts|js|mjs|cjs)$/, '')
  p = p.replace(/(^|\/)index$/, '')
  return p === '' ? 'index' : p
}
