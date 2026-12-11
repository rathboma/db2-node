import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runClp } from '../harness/clp'
import type { Db2TestServer } from '../harness/config'

/** The seed creates everything in this schema. */
export const SEED_SCHEMA = 'DB2NODE'

const SEED_DIR = path.dirname(fileURLToPath(import.meta.url))

/** Seed files in run order: `NN-name.sql`. */
export function seedFiles(): string[] {
  return readdirSync(SEED_DIR)
    .filter((f) => /^\d+-.*\.sql$/.test(f))
    .sort()
    .map((f) => path.join(SEED_DIR, f))
}

/** Run every seed file with CLP. Each file is idempotent, so this can run again. */
export async function applySeed(server: Db2TestServer): Promise<void> {
  for (const file of seedFiles()) {
    try {
      await runClp(server, readFileSync(file, 'utf8'))
    } catch (err) {
      throw new Error(`seed ${path.basename(file)} failed: ${(err as Error).message}`, {
        cause: err,
      })
    }
  }
}
