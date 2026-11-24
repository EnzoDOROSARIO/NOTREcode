import type { BuiltinPlugin } from './builtins.ts'
import type { MaocodeConfig } from './config.ts'

/** Whether `entry` loads under `config`: an explicit `enabled` wins, then the default, then what its config asks for. */
export const isBuiltinEnabled = (entry: BuiltinPlugin, config: MaocodeConfig) => {
  const settings = config.plugins.builtin[entry.id]
  return settings?.enabled ?? (entry.enabledByDefault || (entry.enabledWhen?.(settings?.config ?? {}) ?? false))
}
