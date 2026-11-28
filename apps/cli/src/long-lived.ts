import type { CliRuntimeOptions } from './runtime.ts'

/**
 * What every in-process surface that stays open passes to `withCliRuntime` (`mao repl`, `mao tui`): the installation's
 * `plugins.load` (default `watch`), so a plugin file dropped into a source directory, or a `config.json` edit made in
 * another shell, reaches the running process as a new generation instead of waiting for a restart.
 *
 * `mao mcp serve`, `mao serve` and the shared daemon already boot this way. A one-shot command keeps loading once
 * (`oneShotPluginLoad`), because it never lives long enough to apply anything.
 */
export const longLived: CliRuntimeOptions = { pluginLoad: 'config' }
