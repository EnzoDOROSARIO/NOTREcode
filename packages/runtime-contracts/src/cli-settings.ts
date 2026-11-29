import { Schema } from 'effect'

/**
 * One shortcut's key: lower-case letters you type in place of a command word (`s`, `tl`), optionally scoped to the group
 * it answers inside (`threads.n` works at `mao t n`, while `mao n` stays whatever `n` means at the root).
 */
const ShortcutLetters = Schema.String.check(
  Schema.isPattern(/^(?:[a-z][a-z0-9-]*\.)?[a-z]{1,4}$/u, {
    message: 'expected one to four lower-case letters, such as "s", or "threads.n" for a letter only the thread group answers to',
  }),
)

/**
 * `cli.shortcuts`: the letters a person may type instead of a command word (`{"s": "inbox"}` makes `mao s` spell
 * `mao inbox`). Keys are the letter, or `group.letter` for one that answers only inside a group; values are the command
 * path it spells. A `null` value asks to remove a letter, and is refused with the guidance that a shortcut is repointed,
 * never removed: the letter a command was declared with belongs to that command.
 */
export const CliShortcuts = Schema.Record(ShortcutLetters, Schema.NullOr(Schema.String))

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
  /**
   * The letters typed in place of a command word: `{"s": "inbox"}` makes `mao s` run `mao inbox`, and
   * `{"threads.l": "threads list"}` reaches a verb inside a group. Read before any runtime boots (the parser, `--help`,
   * completion and the unknown-command guard read the words it spells out), so `mao guide commands` lists the effective
   * table. A key that does not fit the command it names is refused with the spelling that would, never silently taken over.
   */
  shortcuts: Schema.optionalKey(CliShortcuts),
})
export type CliFileSettings = typeof CliFileSettings.Type
