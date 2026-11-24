import { builtin, type BuiltinPlugin } from '@maocode/runtime'
import { Schema } from 'effect'

/**
 * The `plugin-manager` built-in. It lives here, not in the runtime's list, because the manager boots runtimes itself
 * (conformance, packs): hosts append it, as they append `@maocode/config`. Imported lazily: a boot never evaluates the
 * installer, the git/npm fetchers or the packs until an operation is called.
 */
export const pluginManagerBuiltin: BuiltinPlugin = builtin({
  id: 'plugin-manager',
  description: 'Install, update, remove, enable, disable and configure plugins and packs, with a lockfile and guided onboarding.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  manifest: {
    name: 'Plugin manager',
    capabilities: { operations: ['plugins.*', 'packs.*', 'onboarding.status'], permissions: ['fs', 'net', 'process'] },
  },
  load: async () => [(await import('./plugin.ts')).pluginManagerPlugin],
})
