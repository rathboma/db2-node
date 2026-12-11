import { defineConfig } from 'vitest/config'

// `pnpm test:remote`: the reduced suite for a server you name, such as Db2
// for z/OS or IBM i, which have no Docker image. See README.md#other-platforms-zos-and-ibm-i.
export default defineConfig({
  test: {
    include: ['test/remote/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['test/helpers/matchers.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // One connection at a time: shared systems such as PUB400 limit them per IP.
    fileParallelism: false,
  },
})
