import { defineConfig } from 'vitest/config'

// `pnpm test:emulator`: the driver against a Db2 for z/OS emulator
// (rathboma/DB2-IBM-zos-dev-emulator) started in-process. No Docker needed.
// See README.md#testing-against-zos-or-ibm-i.
export default defineConfig({
  test: {
    include: ['test/emulator/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['test/helpers/matchers.ts'],
    testTimeout: 30_000,
  },
})
