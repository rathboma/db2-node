import { defineConfig } from 'vitest/config'

// Integration tests against a real Db2 in Docker. See DEVELOPMENT.md#testing.
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['test/helpers/matchers.ts'],
    globalSetup: ['test/integration/harness/global-setup.ts'],
    // Starting Db2 happens in globalSetup; these cover the tests themselves.
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
})
