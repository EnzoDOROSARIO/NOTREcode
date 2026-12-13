import { PluginControl } from '@notrecode/runtime-contracts/services'

import { definePlugin } from '@notrecode/kernel/plugin'
import { ReferencesOptions } from '@notrecode/references/contracts'
import { Effect, Path } from 'effect'
import type { BuiltinPlugin } from './builtins.ts'
import { builtin } from './builtin.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * References (plans/22-dsh-ports.md), off until enabled. The entry stays in the runtime until `PluginControl` is a
 * runtime-contracts service: its clones directory defaults under the installation home only the runtime knows.
 */
const dshPortBuiltins = (): ReadonlyArray<BuiltinPlugin> => [
  builtin({
    id: 'references',
    description: 'References: named outside directories and git clones attached to a thread as read-only material in its instructions.',
    enabledByDefault: false,
    config: ReferencesOptions,
    manifest: { tags: ['agents', 'vcs'], area: 'models', name: 'References', capabilities: { operations: ['references.*'], permissions: ['fs', 'process'] } },
    load: async config => {
      const { referencesPlugin, operations } = await loadPlugin('@notrecode/references')
      return [
        definePlugin({
          id: 'references',
          version: '0.1.0',
          operations,
          setup: Effect.gen(function* () {
            const control = yield* PluginControl
            const path = yield* Path.Path
            return yield* referencesPlugin({ clonesDirectory: path.join(control.home, 'references'), ...config }).setup
          }),
        }),
      ]
    },
  }),
]

export const DshPortsRuntime = { builtins: dshPortBuiltins }
