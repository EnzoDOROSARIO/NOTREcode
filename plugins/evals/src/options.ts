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

/** `plugins.builtin.evals.config`. */
export const EvalsOptions = Schema.Struct({
  /** Replaces the built-in task set whole. */
  tasks: Schema.optionalKey(Schema.Array(EvalTask)),
  /** How a run starts maocode in its scratch home: `mao` on PATH by default. */
  cli: Schema.optionalKey(Schema.Struct({ command: Schema.NonEmptyString, args: Schema.Array(Schema.String) })),
  /** Where runs make their scratch directories; default: the system temporary directory. */
  scratchRoot: Schema.optionalKey(Schema.NonEmptyString),
})
export type EvalsOptions = typeof EvalsOptions.Type
