import { Schema } from 'effect'

/** A flag's name on the command line, with the other spellings it accepts (`--all`, also `-a`). */
const CliFlagName = Schema.Union([Schema.NonEmptyString, Schema.Struct({ name: Schema.NonEmptyString, aliases: Schema.Array(Schema.NonEmptyString) })])

/**
 * One positional argument: the input field it sets (dotted for a nested one, `to.agent`), and the environment variable
 * read when it is omitted (`MAO_THREAD_ID` inside an agent turn). An array field takes every remaining argument
 * (`<file…>`); it comes last. A plugin's `/` command whose declared input already sets a positional skips it, so
 * `/fork 12` fills `atSeq` after the open thread.
 */
const CliPositional = Schema.Union([Schema.NonEmptyString, Schema.Struct({ field: Schema.NonEmptyString, env: Schema.optionalKey(Schema.NonEmptyString) })])

/**
 * What a command's own output decides about its exit code. A query whose result is a verdict (`installation.doctor`
 * answers `worst: fail`) must not exit 0: a script that runs it would pass on a broken installation. `field` is the
 * dotted output field, `fail` the values that mean "did not pass".
 */
export const CliVerdict = Schema.Struct({ field: Schema.NonEmptyString, fail: Schema.NonEmptyArray(Schema.NonEmptyString) })
export type CliVerdict = typeof CliVerdict.Type

/**
 * How the generated `mao` command is spelled, when the operation id is not the name people know: `reviews.get` is
 * `mao review show` (`path`), also reachable as `mao review get` (`aliases`, unlisted in help and completion);
 * `includeRevoked` is `--all` (`flags`, keyed by the dotted input field); `code.diagnostics` takes its files as
 * arguments (`positional`). Every spelling calls the same operation with the same input; `capabilities` only narrows
 * what the one-shot command boots; `verdict` makes a failing result exit non-zero; `default` makes the bare group run it.
 */
export const CliNaming = Schema.Struct({
  path: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)),
  aliases: Schema.optionalKey(Schema.Array(Schema.NonEmptyArray(Schema.NonEmptyString))),
  flags: Schema.optionalKey(Schema.Record(Schema.String, CliFlagName)),
  positional: Schema.optionalKey(Schema.Array(CliPositional)),
  /**
   * The CLI's built-in capabilities the command boots (`[]`: the core profile of threads, runs, inbox, reviews…);
   * omitted boots every one. A one-shot `mao threads list` should not start the agent loop, code intel and the rest.
   */
  capabilities: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** The output field a failing result shows, and the values that fail it: `mao doctor` exits 1 on `worst: fail`. */
  verdict: Schema.optionalKey(CliVerdict),
  /**
   * One of the everyday commands `mao --help` lists: the exposing plugin says so here, where it declares the command,
   * so core holds no list of them. The command's group becomes an everyday entry too (`mao accounts list` → `accounts`);
   * everything else is one name in the help's GROUPS block.
   */
  featured: Schema.optionalKey(Schema.Boolean),
  /**
   * The action a bare group runs: with `inbox.list` marked so, `mao inbox` is `mao inbox list` with its own flags
   * (`--status all`), not the group's help, and `mao inbox --help` still lists every verb below the word. A group's bare
   * form prints its help unless a verb declares itself the default, so the choice is made where the command is declared.
   */
  default: Schema.optionalKey(Schema.Boolean),
})
export type CliNaming = typeof CliNaming.Type
