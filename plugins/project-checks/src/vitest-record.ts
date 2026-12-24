import { Schema } from 'effect'

/**
 * Vitest's dependency record (`<cacheDir>/vitest/<hash>/dependencies.json`), every field it writes. `VitestRecord` is the
 * whole format: a test that needs a record writes it through this Schema, and `test-select-recording.test.ts` decodes a
 * real run's file with it, so a Vitest release that changes the format turns that test red instead of leaving the written
 * records behind. `Records` is the part the selector reads, taken from the same fields.
 */

/** One row: when its run started, and what it loaded, as indices into the project's `modules`. */
const Row = Schema.Struct({ at: Schema.Number, deps: Schema.Array(Schema.Number) })

const Project = Schema.Struct({
  /** Every module a row names, as paths relative to the checkout. */
  modules: Schema.Array(Schema.String),
  /** The config files the project read (`vitest.config.ts` and every module it imports). */
  config: Schema.optionalKey(Row),
  /** The global setup files (`tooling/test-leaks/global.ts` and every module it imports). */
  globalSetup: Schema.optionalKey(Row),
  /** Per test file, what its last whole run loaded. */
  files: Schema.Record(Schema.String, Row),
})

export const VitestRecord = Schema.Struct({ version: Schema.Literal(2), projects: Schema.Record(Schema.String, Project) })
export type VitestRecord = typeof VitestRecord.Type

const ReadRow = Schema.Struct({ deps: Row.fields.deps })

/**
 * One project's record, as much as the selector reads. Every part may be missing: a merged or cut record still answers for
 * what it holds.
 */
const ProjectRecord = Schema.Struct({
  modules: Schema.optionalKey(Project.fields.modules),
  config: Schema.optionalKey(ReadRow),
  globalSetup: Schema.optionalKey(ReadRow),
  files: Schema.optionalKey(Schema.Record(Schema.String, ReadRow)),
})
export type ProjectRecord = typeof ProjectRecord.Type

/** The record file itself: every project its last run recorded, keyed by project name. */
export const Records = Schema.Struct({ projects: Schema.Record(Schema.String, ProjectRecord) })
