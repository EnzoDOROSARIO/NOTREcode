import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'poc/*/test/**/*.test.ts'],
    // Tests must be fast and wait on signals, not time. A test that needs longer sets its own timeout and says why.
    testTimeout: 2_000,
    hookTimeout: 2_000,
    slowTestThreshold: 300,
  },
})
