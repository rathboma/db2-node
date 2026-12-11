import { defineConfig, mergeConfig } from 'vitest/config'
import integration from './vitest.integration.config'

// `pnpm fixtures:record`: only the recorder, with recording switched on.
export default mergeConfig(
  integration,
  defineConfig({
    test: {
      include: ['test/integration/recorder/**/*.test.ts'],
      env: { DB2_RECORD_FIXTURES: '1' },
    },
  }),
)
