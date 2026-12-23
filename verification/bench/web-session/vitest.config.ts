import { defineConfig } from 'vitest/config'

// Measurements, in no test project and no gate: this config includes only the two files beside it.
export default defineConfig({
  test: {
    name: 'web-session-bench',
    include: ['verification/bench/web-session/*.test.ts'],
    testTimeout: 240_000,
    hookTimeout: 60_000,
    isolate: false,
    pool: 'threads',
    maxWorkers: 1,
    reporters: ['default'],
  },
})
