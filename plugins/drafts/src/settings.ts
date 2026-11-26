import { Schema } from 'effect'
import { defaultMaxLogUpdates, maxDraftCharacters, maxUpdateBytes } from './contracts.ts'

/**
 * The plugin configuration (`plugins.builtin.drafts.config`), schema-only so a boot that never enables drafts pays
 * nothing for Yjs. Every field has a default, so enabling the built-in needs nothing else; the bounds exist because
 * memory, storage and the re-read window all have to be bounded.
 */

/** Drafts one installation keeps by default. */
export const defaultMaxDrafts = 500
/** Materialized documents the process keeps in memory by default (one per co-edited draft, most recently used last). */
export const defaultMaxCachedDocuments = 32
/** The thread composer binds to the thread's shared draft by default; `off` keeps it local to each person. */
const defaultComposer = 'auto'

/** `auto` binds the composer to the thread's shared draft once two people watch the thread; `off` never does. */
const ComposerMode = Schema.Literals(['auto', 'off'])

export const DraftsOptions = Schema.Struct({
  /** Characters one draft holds; a write past it is refused and changes nothing. Default 200 000. */
  maxCharacters: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 2_000_000 }))).annotate({
    description: 'Characters one draft holds; a write past it is refused and changes nothing. Default 200 000.',
  }),
  /** CRDT updates the log keeps before folding into a snapshot. Default 64: the log is a resume window, not a history. */
  maxLogUpdates: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description: 'CRDT updates the log keeps before folding into a snapshot. Default 64: the log is a resume window, not a history.',
  }),
  /** Drafts one installation keeps; creating past it is refused with a hint to remove one. Default 500. */
  maxDrafts: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 }))).annotate({
    description: 'Drafts one installation keeps; creating past it is refused with a hint to remove one. Default 500.',
  }),
  /** Bytes one `drafts.update` may carry after base64 decoding. Default 8 MiB. */
  maxUpdateBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 64 * 1024 * 1024 }))).annotate({
    description: 'Bytes one `drafts.update` may carry after base64 decoding. Default 8 MiB.',
  }),
  /** Materialized documents kept in memory for the co-edited drafts. Default 32. */
  maxCachedDocuments: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))).annotate({
    description: 'Materialized documents kept in memory for the co-edited drafts. Default 32.',
  }),
  /** Whether a thread's composer becomes the thread's shared draft: `auto` (default) once two people watch it, `off` never. */
  composer: Schema.optionalKey(ComposerMode).annotate({
    description: "Whether a thread's composer becomes the thread's shared draft: `auto` (default) once two people watch it, `off` never.",
  }),
})
export type DraftsOptions = typeof DraftsOptions.Type

export const defaultsOf = {
  maxCharacters: maxDraftCharacters,
  maxLogUpdates: defaultMaxLogUpdates,
  maxDrafts: defaultMaxDrafts,
  maxUpdateBytes,
  maxCachedDocuments: defaultMaxCachedDocuments,
  composer: defaultComposer,
} as const
