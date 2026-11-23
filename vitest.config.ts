import { defineConfig } from 'vitest/config'

/** Tests that start real processes, browsers or workerd. Everything else runs in-process. */
const system = [
  'poc/web-hmr/test/web-hmr.test.ts',
  'poc/deploy-cloudflare/test/workerd-profile.test.ts',
  'poc/durability/test/*.test.ts',
  'poc/distributed/test/distributed.test.ts',
  'poc/federation/test/*.test.ts',
  'poc/interop/test/*.test.ts',
  'poc/startup/test/*.test.ts',
]

const shared = {
  // Tests must be fast and wait on signals, not time. A test that needs longer sets its own timeout and says why.
  testTimeout: 2_000,
  hookTimeout: 2_000,
  slowTestThreshold: 300,
  // Test files share one module graph per worker: Effect and the kernel load once instead of once per file.
  isolate: false,
  pool: 'threads' as const,
}

export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: 'unit', include: ['packages/*/test/**/*.test.ts', 'plugins/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'deploy/test/**/*.test.ts', 'poc/*/test/**/*.test.ts'], exclude: [...system, '**/*.system.test.ts'] } },
      { test: { ...shared, name: 'system', include: [...system, 'packages/*/test/**/*.system.test.ts', 'plugins/*/test/**/*.system.test.ts', 'apps/*/test/**/*.system.test.ts', 'deploy/test/**/*.system.test.ts'] } },
    ],
  },
})
