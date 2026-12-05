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
  config: Schema.Struct({
    updates: Schema.optionalKey(
      Schema.Struct({
        checkout: Schema.optionalKey(Schema.NonEmptyString).annotate({
          description: 'The maocode checkout Update maocode reads and moves. Default: the checkout this maocode runs from, if any.',
        }),
        remote: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The remote it follows. Default origin.' }),
        branch: Schema.optionalKey(Schema.NonEmptyString).annotate({ description: 'The branch of that remote it follows. Default main.' }),
      }),
    ).annotate({ description: "Update maocode: the checkout, remote and branch the status bar's Update chip and its panel follow." }),
  }),
  manifest: {
    tags: ['ui'],
    area: 'plugins',
    core: true,
    name: 'Plugin manager',
    capabilities: { operations: ['plugins.*', 'packs.*', 'onboarding.status'], permissions: ['fs', 'net', 'process'] },
  },
  load: async config => [(await import('./plugin.ts')).makePluginManagerPlugin({ updates: config.updates ?? {} })],
})
