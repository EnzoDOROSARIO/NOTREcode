import { Schema } from 'effect'

/** A flag's name on the command line, with the other spellings it accepts (`--all`, also `-a`). */
export const CliFlagName = Schema.Union([Schema.NonEmptyString, Schema.Struct({ name: Schema.NonEmptyString, aliases: Schema.Array(Schema.NonEmptyString) })])
export type CliFlagName = typeof CliFlagName.Type

/**
 * One positional argument: the input field it sets, and the environment variable read when it is omitted
 * (`MAO_THREAD_ID` inside an agent turn). An array field takes every remaining argument (`<file…>`); it comes last.
 */
export const CliPositional = Schema.Union([
  Schema.NonEmptyString,
  Schema.Struct({ field: Schema.NonEmptyString, env: Schema.optionalKey(Schema.NonEmptyString) }),
])
export type CliPositional = typeof CliPositional.Type

/**
 * How the generated `mao` command is spelled, when the operation id is not the name people know: `reviews.get` is
 * `mao review show` (`path`), also reachable as `mao review get` (`aliases`, unlisted in help and completion);
 * `includeRevoked` is `--all` (`flags`, keyed by the dotted input field); `code.diagnostics` takes its files as
 * arguments (`positional`). Every spelling calls the same operation with the same input; `capabilities` only narrows
 * what the one-shot command boots.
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
})
export type CliNaming = typeof CliNaming.Type
