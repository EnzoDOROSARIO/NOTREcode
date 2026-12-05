import { Schema } from 'effect'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** A file tree as path → content: what a task starts from and what it must end with. */
const Files = Schema.Record(Schema.String, Schema.String)

/**
 * One deterministic task: a prompt, the files the workspace starts with, the exact files it must end with, and the
 * scripted transcript a dry run replays instead of a model (the `MAOCODE_SCRIPTED_MODEL` format), so the whole pipeline
 * is proven at zero tokens.
 */
export const EvalTask = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/)),
  title: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString,
  files: Files,
  expect: Files,
  /** What one run is guessed to spend, for the estimate shown before a run starts. */
  tokenGuess: Schema.Struct({ input: Count, output: Count }),
  script: Schema.Array(Schema.Json),
})
export type EvalTask = typeof EvalTask.Type

/**
 * One subscription account a run signs in with: the official CLI's own credential file, copied into each run's private
 * profile and removed with it. The copy is the CLI's file as is (never read for a token); when the CLI rotated it during
 * the run, it is written back, so a refreshed login does not leave the original holding a revoked token.
 */
const AccountId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/)).annotate({
  description: 'The account id inside each run, as routes name it (`codex-alex2`, `opencode-go_mathias`).',
})

const CliAccount = Schema.Struct({
  id: AccountId,
  kind: Schema.Literals(['codex', 'opencode', 'claude']),
  credentials: Schema.NonEmptyString.check(Schema.isStartingWith('/')).annotate({
    description:
      'Absolute path of the CLI’s credential file: Codex `<CODEX_HOME>/auth.json`, OpenCode `<XDG_DATA_HOME>/opencode/auth.json`, Claude `<CLAUDE_CONFIG_DIR>/.credentials.json`.',
  }),
})

/** An API-key account, registered in each run by its secret reference: the run resolves the key itself, nothing is copied. */
const ApiAccount = Schema.Struct({
  id: AccountId,
  kind: Schema.Literal('api'),
  provider: Schema.NonEmptyString.annotate({ description: 'The models provider the key pays for (`opencode-go`, `deepseek`).' }),
  secret: Schema.String.check(Schema.isStartingWith('secret:')).annotate({ description: 'The key as a reference (`secret:ALIAS`), never a value.' }),
})

export const EvalAccount = Schema.Union([CliAccount, ApiAccount])
export type EvalAccount = typeof EvalAccount.Type

/** The `evals.*` settings (`mao config search evals`). */
export const EvalsOptions = Schema.Struct({
  /** Subscription accounts every real run signs in with, each from a per-run copy of its credential file. */
  accounts: Schema.optionalKey(Schema.Array(EvalAccount)).annotate({
    description: 'The accounts every real eval run signs in with: each run gets its own copy of the credentials, never the original.',
  }),
  /** Replaces the built-in task set whole. */
  tasks: Schema.optionalKey(Schema.Array(EvalTask)).annotate({
    description: 'The tasks every eval runs, replacing the built-in set whole. Unset: the built-in tasks.',
  }),
  /** How a run starts maocode in its scratch home: `mao` on PATH by default. */
  cli: Schema.optionalKey(Schema.Struct({ command: Schema.NonEmptyString, args: Schema.Array(Schema.String) })).annotate({
    description: 'The command and arguments a run starts maocode with in its scratch home. Default: `mao` on PATH.',
  }),
  /** Where runs make their scratch directories; default: the system temporary directory. */
  scratchRoot: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: 'The directory runs make their scratch homes and workspaces in. Default: the system temporary directory.',
  }),
})
export type EvalsOptions = typeof EvalsOptions.Type
