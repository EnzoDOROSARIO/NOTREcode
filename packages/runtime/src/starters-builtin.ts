import { PluginControl } from '@notrecode/runtime-contracts/services'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** What `plugins.builtin.starters.config` holds: nothing yet, and a Schema so the entry is configurable like any other. */
const StartersConfig = Schema.Struct({})

/**
 * Three starter tasks for an empty thread (VISION §2.14), from the project the installation runs for: its README,
 * package scripts, test files and open TODOs. Off by default: a new thread's composer draws no suggestion row above it,
 * and an owner who wants the rows turns the plugin on (`plugins.builtin.starters.enabled`).
 */
export const startersBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'starters',
    description:
      'Three starter tasks for an empty thread, derived from the project this installation runs for: its README, package scripts, test files and open TODOs. Each task is a title and the prompt picking it puts in the composer; nothing is sent.',
    enabledByDefault: false,
    config: StartersConfig,
    manifest: { tags: ['ui', 'agents'], area: 'general', capabilities: { operations: ['starters.list'], permissions: ['fs'] } },
    load: async () => {
      const [starters, exposures] = await Promise.all([loadPlugin('@notrecode/starters'), import('@notrecode/starters/exposures')])
      const plugin = starters.startersPlugin()
      return [
        definePlugin({
          id: 'starters',
          version: plugin.version,
          operations: plugin.operations ?? [],
          setup: Effect.gen(function* () {
            const active = yield* (yield* PluginControl).active

            return [
              ...(yield* plugin.setup),
              ...(active.builtin.includes('mcp') ? [exposeTools({ name: 'starters', entries: exposures.startersExposureEntries })] : []),
            ]
          }),
        }),
      ]
    },
  })
