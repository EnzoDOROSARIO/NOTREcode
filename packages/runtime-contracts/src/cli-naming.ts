import { Schema } from 'effect'

/** A flag's name on the command line, with the other spellings it accepts (`--all`, also `-a`). */
const CliFlagName = Schema.Union([Schema.NonEmptyString, Schema.Struct({ name: Schema.NonEmptyString, aliases: Schema.Array(Schema.NonEmptyString) })])

/**
 * One positional argument: the input field it sets (dotted for a nested one, `to.agent`), and the environment variable
 * read when it is omitted (`NOTRE_THREAD_ID` inside an agent turn). An array field takes every remaining argument
 * (`<file…>`); it comes last. A plugin's `/` command whose declared input already sets a positional skips it, so
 * `/fork 12` fills `atSeq` after the open thread.
 */
const CliPositional = Schema.Union([Schema.NonEmptyString, Schema.Struct({ field: Schema.NonEmptyString, env: Schema.optionalKey(Schema.NonEmptyString) })])

/**
 * What a command's own output decides about its exit code. A query whose result is a verdict (`installation.doctor`
 * answers `worst: fail`) must not exit 0: a script that runs it would pass on a broken installation. `field` is the
 * dotted output field, `fail` the values that mean "did not pass", `hint` the next step when the generic one (each
 * failing entry's own hint) does not fit the output.
 */
export const CliVerdict = Schema.Struct({
  field: Schema.NonEmptyString,
  fail: Schema.NonEmptyArray(Schema.NonEmptyString),
  hint: Schema.optionalKey(Schema.NonEmptyString),
})
export type CliVerdict = typeof CliVerdict.Type

/**
 * One `aliases` entry: an alternative spelling of the whole command path (`['review', 'get']`), or a one-letter
 * shortcut (`'i'`), which is the letter a plugin asks for instead of the one its command's word would derive.
 */
const CliAlias = Schema.Union([Schema.NonEmptyString, Schema.NonEmptyArray(Schema.NonEmptyString)])

/**
 * How the generated `notre` command is spelled, when the operation id is not the name people know: `reviews.get` is
 * `notre review show` (`path`), also reachable as `notre review get` (`aliases` with a path, unlisted in help and
 * completion); `includeRevoked` is `--all` (`flags`, keyed by the dotted input field); `code.diagnostics` takes its files
 * as arguments (`positional`). A one-letter `aliases` entry (`inbox.list` declares `i`) is a shortcut the plugin claims:
 * it spells the group's word when the command is its group's `default` (`notre i` is `notre inbox`), else the command's own
 * word where it sits (`notre notes archive` answers to `a` under `notes`). The CLI resolves a claimed letter against every
 * other claim, so a built-in command always keeps its letter and two plugins claiming one letter both lose it
 * (`packages/runtime-contracts/src/cli-aliases.ts`). Every spelling calls the same operation with the same input;
 * `capabilities` only narrows what the one-shot command boots; `verdict` makes a failing result exit non-zero;
 * `default` makes the bare group run it.
 */
export const CliNaming = Schema.Struct({
  path: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)),
  aliases: Schema.optionalKey(Schema.Array(CliAlias)),
  flags: Schema.optionalKey(Schema.Record(Schema.String, CliFlagName)),
  positional: Schema.optionalKey(Schema.Array(CliPositional)),
  /**
   * The CLI's built-in capabilities the command boots (`[]`: the core profile of threads, runs, inbox, reviews…);
   * omitted boots every one. A one-shot `notre threads list` should not start the agent loop, code intel and the rest.
   */
  capabilities: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** The output field a failing result shows, and the values that fail it: `notre doctor` exits 1 on `worst: fail`. */
  verdict: Schema.optionalKey(CliVerdict),
  /**
   * One of the everyday commands `notre --help` lists: the exposing plugin says so here, where it declares the command,
   * so core holds no list of them. The command's group becomes an everyday entry too (`notre accounts list` → `accounts`);
   * everything else is one name in the help's GROUPS block.
   */
  featured: Schema.optionalKey(Schema.Boolean),
  /**
   * The action a bare group runs: with `inbox.list` marked so, `notre inbox` is `notre inbox list` with its own flags
   * (`--status all`), not the group's help, and `notre inbox --help` still lists every verb below the word. A group's bare
   * form prints its help unless a verb declares itself the default, so the choice is made where the command is declared.
   */
  default: Schema.optionalKey(Schema.Boolean),
})
export type CliNaming = typeof CliNaming.Type
