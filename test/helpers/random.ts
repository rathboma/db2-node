/** Small seeded PRNG (mulberry32) so fuzz failures reproduce from the seed. */
export function seededRandom(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (max: number) => Math.floor(next() * max)
  const bytes = (n: number) => Buffer.from(Array.from({ length: n }, () => int(256)))
  return { next, int, bytes }
}

export type Random = ReturnType<typeof seededRandom>

/** Fuzz seed: `FUZZ_SEED=123 pnpm test` reproduces a run; defaults to a fixed seed. */
export const FUZZ_SEED = Number(process.env.FUZZ_SEED ?? 0x5eed)
