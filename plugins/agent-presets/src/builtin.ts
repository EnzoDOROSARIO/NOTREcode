import type { Plugin } from '@maocode/kernel'
import type { FileSystem, Path } from 'effect'
import { AgentPresetsOptions } from './plugin-options.ts'

/** What the runtime's `builtin()` helper takes, spelled structurally so this package does not depend on the runtime. */
interface BuiltinShape {
  readonly id: string
  readonly description: string
  readonly enabledByDefault: boolean
  readonly config: typeof AgentPresetsOptions
  readonly threadSettings: ReadonlyArray<string>
  readonly manifest: { readonly name: string; readonly capabilities: { readonly operations: ReadonlyArray<string> } }
  readonly load: (config: AgentPresetsOptions) => Promise<ReadonlyArray<Plugin<FileSystem.FileSystem | Path.Path>>>
}

/**
 * The `agent-presets` built-in entry, built with the runtime's own `builtin` helper (`agentPresetsBuiltin(builtin)`).
 * On by default: it costs nothing until a thread or the installation chooses a preset, and a thread without one runs
 * exactly as before. Its `preset` setting takes a thread value, which is how a thread chooses its preset.
 */
export const agentPresetsBuiltin = <Entry>(builtin: (options: BuiltinShape) => Entry): Entry =>
  builtin({
    id: 'agent-presets',
    description: 'Agent presets: named roles (prompt, model, tool policy, stricter approvals) chosen per thread or as the default.',
    enabledByDefault: true,
    config: AgentPresetsOptions,
    threadSettings: ['preset'],
    manifest: { name: 'Agent presets', capabilities: { operations: ['agentPresets.*'] } },
    // Imported lazily: a boot with the entry off never evaluates the plugin.
    load: async config => [(await import('./plugin.ts')).agentPresetsPlugin(config)],
  })
