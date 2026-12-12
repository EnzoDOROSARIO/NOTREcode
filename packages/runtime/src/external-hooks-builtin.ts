import { definePlugin } from '@notrecode/kernel'
import { ExternalHooksSettings } from '@notrecode/external-hooks/contracts'
import { Effect } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { RuntimeConfig } from './config.ts'
import { PluginControl } from './plugin-control.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * External hooks (`hooks.*`): Claude Code / Codex `hooks.json` handlers as typed contributions (PreToolUse → admit and
 * prepare, PostToolUse → finalize or observe, UserPromptSubmit → prepare on messages.send, SessionStart and Stop →
 * observers). Off by default: each handler spawns a process per matching call. Enabling it, or listing `sources`, turns it on.
 */
export const externalHooksBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'external-hooks',
    description: 'Run Claude Code / Codex hooks.json handlers unmodified as typed contributions, each approved by a person.',
    enabledByDefault: false,
    enabledWhen: config => typeof config === 'object' && config !== null && ('sources' in config || 'hooks' in config),
    config: ExternalHooksSettings,
    manifest: { tags: ['integrations'], area: 'plugins', name: 'External hooks', capabilities: { operations: ['hooks.*'], permissions: ['fs', 'process'] } },
    load: async settings => {
      const { externalHooksPlugin, operations } = await loadPlugin('@notrecode/external-hooks')
      // One plugin object for the process: its run history and rewrite cache outlive generation refreshes.
      let plugin: ReturnType<typeof externalHooksPlugin> | undefined
      return [
        definePlugin({
          id: 'external-hooks',
          version: '0.1.0',
          operations,
          setup: Effect.gen(function* () {
            const config = yield* RuntimeConfig
            const control = yield* PluginControl
            plugin ??= externalHooksPlugin({ home: config.home, project: config.project, projectTrusted: control.projectTrusted, settings })
            return yield* plugin.setup
          }),
        }),
      ]
    },
  })
