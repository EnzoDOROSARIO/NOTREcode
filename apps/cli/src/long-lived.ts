import type { CliRuntimeOptions } from './runtime.ts'

/**
 * What every in-process surface that stays open passes to `withCliRuntime` (`notre repl`, `notre tui`): the installation's
 * `plugins.load` (default `watch`), so a plugin file dropped into a source directory, or a `config.json` edit made in
 * another shell, reaches the running process as a new generation instead of waiting for a restart.
 *
 * `notre mcp serve`, `notre serve` and the shared daemon already boot this way. A one-shot command keeps loading once
 * (`oneShotPluginLoad`), because it never lives long enough to apply anything. A person watches these surfaces, so they
 * also drive the runs they start, where a one-shot command leaves them to a live server.
 */
export const longLived: CliRuntimeOptions = { pluginLoad: 'config', drivesRuns: true }
