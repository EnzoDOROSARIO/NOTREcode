import { Effect, Schema } from 'effect'

/**
 * Which test files a change has to run, or why the records cannot answer it.
 *
 * `Selected.files` are the files the record selected; `recorded` counts the ones the map knows, and `unrecorded` names
 * the ones that run only because no record exists for them (Vitest's own rule: a test file without a record always
 * runs). `Full` names the reason the answer is the whole `unit` project and the paths that decided it.
 */
export const Selection = Schema.Union([
  Schema.TaggedStruct('Selected', {
    files: Schema.Array(Schema.String),
    recorded: Schema.Number,
    unrecorded: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct('Full', {
    reason: Schema.Literals(['toolchain', 'added', 'deleted', 'no-record']),
    paths: Schema.Array(Schema.String),
  }),
])
export type Selection = typeof Selection.Type

/** Stub for the failing-first commit: every answer is the whole project, so the record cases are the red assertions. */
export const select = (_input: { readonly base: string; readonly cwd: string }): Effect.Effect<Selection> =>
  Effect.succeed<Selection>({ _tag: 'Full', reason: 'no-record', paths: [] })
