import { Schema } from 'effect'

/**
 * The plugin configuration (`plugins.builtin.spaces.config`), schema-only so a boot that never enables spaces pays
 * nothing for Yjs. Every field has a default, so enabling the built-in needs nothing else. The page body bound is not
 * here: it is the drafts `maxCharacters` bound, because a page body is a drafts document.
 */

/** Seconds between two checkpoints of one person's edits, when the author does not change. */
const defaultCheckpointSeconds = 60
/** Revisions one page keeps; the oldest are dropped past it, so a history is bounded. */
const defaultMaxRevisionsPerPage = 100
/** Pages one installation keeps; creating past it is refused with a hint. */
const defaultMaxPages = 2_000
/** Characters of inline pinned page text one thread's instructions carry at most (used from C5 on). */
const defaultPinnedInlineChars = 4_000

export const SpacesOptions = Schema.Struct({
  /** Seconds between two checkpoints of the same author's edits. Default 60. */
  checkpointSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 }))),
  /** Revisions one page keeps, oldest dropped first. Default 100. */
  maxRevisionsPerPage: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))),
  /** Pages one installation keeps. Default 2000. */
  maxPages: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))),
  /** Inline characters the pinned pages of one thread add to its instructions. Default 4000. */
  pinnedInlineChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))),
})
export type SpacesOptions = typeof SpacesOptions.Type

export const defaultsOf = {
  checkpointSeconds: defaultCheckpointSeconds,
  maxRevisionsPerPage: defaultMaxRevisionsPerPage,
  maxPages: defaultMaxPages,
  pinnedInlineChars: defaultPinnedInlineChars,
} as const
