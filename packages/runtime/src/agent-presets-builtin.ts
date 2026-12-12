import { AgentPresetsOptions } from '@notrecode/agent-presets/settings'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Agent presets: named roles (prompt, model, tool policy, stricter approvals) chosen per thread or as the default. On by
 * default: it costs nothing until a thread or the installation chooses a preset, and a thread without one runs exactly
 * as before. Its `preset` setting takes a thread value, which is how a thread chooses its preset.
 *
 * The entry lives here, not in the plugin package, so the runtime imports the config Schema only and the plugin module
 * loads when a boot enables it.
 */
export const agentPresetsBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'agent-presets',
    description: 'Agent presets: named roles (prompt, model, tool policy, stricter approvals) chosen per thread or as the default.',
    enabledByDefault: true,
    config: AgentPresetsOptions,
    threadSettings: ['preset'],
    manifest: { tags: ['agents'], area: 'models', name: 'Agent presets', capabilities: { operations: ['agentPresets.*'] } },
    load: async config => [(await loadPlugin('@notrecode/agent-presets')).agentPresetsPlugin(config)],
  })
