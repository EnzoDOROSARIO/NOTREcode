import { definePlugin } from '@notrecode/kernel'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { RuntimeConfig } from './config.ts'
import { PluginControl } from './plugin-control.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const NoConfig = Schema.Struct({})

/**
 * Compositions (`operations.configure`, `compositions.*`): the installation's versioned composition, JSON/YAML files under
 * `<home>/compositions` and a trusted project's `.notrecode/compositions`, agent proposals a person approves. On by default:
 * configuring an operation is itself an operation. It is the runtime's only `arrangers` entry (`contributionArrangers`).
 */
export const compositionsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'compositions',
    description:
      'Configure how operations compose as data (operations.configure): versioned compositions with history, diff, rollback, files and agent proposals.',
    enabledByDefault: true,
    config: NoConfig,
    manifest: {
      tags: ['experimental'],
      area: 'plugins',
      name: 'Compositions',
      // `operations.list` and `operations.explain` are what its Operations panel reads (the runtime's registry, not this
      // plugin's): declared so the panel's sandboxed frame is granted them (`plugins.list` → calls).
      capabilities: {
        operations: ['operations.configure', 'operations.options', 'compositions.*'],
        permissions: ['fs', 'process'],
        access: { operations: ['operations.explain', 'operations.list'] },
      },
    },
    load: async () => {
      const { compositionsPlugin, operations } = await loadPlugin('@notrecode/compositions')
      const { commandHookBlock } = await import('@notrecode/external-hooks/block')
      return [
        definePlugin({
          id: 'compositions',
          version: '0.1.0',
          operations,
          setup: Effect.gen(function* () {
            const config = yield* RuntimeConfig
            const control = yield* PluginControl
            const cwd = config.project ?? config.home
            return yield* compositionsPlugin({
              home: config.home,
              project: config.project,
              projectTrusted: control.projectTrusted,
              blocks: [commandHookBlock({ cwd })],
            }).setup
          }),
        }),
      ]
    },
  })
