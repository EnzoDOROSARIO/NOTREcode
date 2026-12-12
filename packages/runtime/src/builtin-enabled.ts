import type { BuiltinPlugin } from './builtins.ts'
import type { NotrecodeConfig } from './config.ts'

/** What `isBuiltinEnabled` reads: the record of built-in switches, so a caller asking about one id builds no more than that. */
type BuiltinSwitches = Pick<NotrecodeConfig['plugins'], 'builtin'>

/** Whether `entry` loads under `config`: an explicit `enabled` wins, then the default, then what its config asks for. */
export const isBuiltinEnabled = (entry: BuiltinPlugin, config: { readonly plugins: BuiltinSwitches }) => {
  const settings = config.plugins.builtin[entry.id]
  return settings?.enabled ?? (entry.enabledByDefault || (entry.enabledWhen?.(settings?.config ?? {}) ?? false))
}
