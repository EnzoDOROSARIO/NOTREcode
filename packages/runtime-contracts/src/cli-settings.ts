import { Schema } from 'effect'

/**
 * `<home>/config.json`'s `cli` section: what a terminal `mao` is, and how it reaches the shared server of this
 * installation. Kept in `@maocode/runtime-contracts` so an entry point can read it without importing `@maocode/runtime`
 * (which costs 400 ms of boot before the first prompt).
 */
export const CliFileSettings = Schema.Struct({
  /** What bare `mao` opens on a terminal: the line REPL (default) or the full-screen TUI. `mao repl` and `mao tui` open either. */
  defaultInterface: Schema.optionalKey(Schema.Literals(['repl', 'tui'])),
  /**
   * Whether `mao` and `mao tui` attach to this installation's shared server. `auto` (default) starts one on demand,
   * `attach` joins one that already runs without ever starting it, `off` stays in-process. `MAOCODE_SHARED_SERVER` wins.
   */
  sharedServer: Schema.optionalKey(Schema.Literals(['off', 'attach', 'auto'])),
  /** Minutes without a terminal or a loaded project after which the shared server exits. Default 5. */
  sharedServerIdleMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))),
  /** Minutes a project's runtime stays loaded in the shared server after its last connection. Default 10. */
  sharedServerProjectIdleMinutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))),
  /** Project runtimes one shared server hosts at once; past it the client runs in-process. Default 16. */
  sharedServerMaxProjects: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 256 }))),
})
export type CliFileSettings = typeof CliFileSettings.Type
