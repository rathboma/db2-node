// Layer numbers for the architecture in README.md#architecture.
// A file may import from its own layer or any lower layer, never a higher one.
// Paths are relative to src/. The longest matching prefix wins.
export const LAYERS = [
  { prefix: 'trace/', layer: 0, name: 'trace (shared)' },
  { prefix: 'transport/', layer: 1, name: 'transport' },
  { prefix: 'encoding/', layer: 2, name: 'codecs' },
  { prefix: 'types/', layer: 2, name: 'codecs' },
  { prefix: 'protocol/', layer: 2, name: 'codecs' },
  { prefix: 'protocol/commands/', layer: 3, name: 'commands' },
  { prefix: 'session/', layer: 4, name: 'session' },
  { prefix: 'statement/', layer: 5, name: 'statements' },
  { prefix: 'client/', layer: 6, name: 'public API' },
  { prefix: 'index.ts', layer: 6, name: 'public API' },
]

/** Returns the layer for a path relative to src/, or undefined if unlayered. */
export function layerOf(relPath) {
  let best
  for (const entry of LAYERS) {
    if (relPath.startsWith(entry.prefix) && (!best || entry.prefix.length > best.prefix.length)) {
      best = entry
    }
  }
  return best
}
