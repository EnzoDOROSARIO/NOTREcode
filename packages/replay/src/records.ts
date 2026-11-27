import { Schema } from 'effect'

/**
 * The `.maoreplay` v1 data contract: a manifest line, sequenced records, a footer line. Data only -- never code, never a
 * remote URL -- so importing an archive cannot execute anything. Every field a projector may fill is `Schema.Json`, and
 * the types discriminate on `kind`/`_tag` in one place so a reader rejects an unknown variant instead of ignoring it.
 */

/** The container major: a different major must be refused rather than migrated silently. */
export const replayFormatVersion = 1

export const replaySurfaces = ['web', 'tui', 'generic'] as const
export const ReplaySurface = Schema.Literals(replaySurfaces)
export type ReplaySurface = typeof ReplaySurface.Type

/** Where a record's payload came from: the UI the user drove, a plugin projector, or the scheduler itself. */
export const replaySources = ['ui', 'operation', 'scheduler', 'adapter'] as const
export const ReplaySource = Schema.Literals(replaySources)
export type ReplaySource = typeof ReplaySource.Type

/** A replay-scoped identifier: `call:3`, `stream:7`, the surface's own id. Opaque to the scheduler, never a path. */
const Identifier = Schema.String.pipe(Schema.brand('ReplayIdentifier'))
export type Identifier = typeof Identifier.Type

export const identifier = Schema.decodeUnknownSync(Identifier)

export const ReplayManifest = Schema.Struct({
  kind: Schema.Literal('manifest'),
  formatVersion: Schema.Literal(replayFormatVersion),
  /** Record schemas this archive uses; a reader refuses a major it does not implement. */
  recordVersion: Schema.Literal(1),
  producer: Schema.Struct({
    name: Schema.String,
    revision: Schema.optionalKey(Schema.String),
    build: Schema.optionalKey(Schema.String),
  }),
  surface: ReplaySurface,
  /** Deterministic id scheme: `seeded` replays the same ids from the same seed, `recorded` injects recorded values. */
  idScheme: Schema.Literals(['seeded', 'recorded']),
  seed: Schema.Int,
  /** Virtual wall origin (Unix ms) and monotonic origin (ns): the clock every record's offset is measured from. */
  wallOriginMillis: Schema.Int,
  monotonicOriginNanos: Schema.Int,
  /** How the capture was scoped: a policy version plus what coverage it claims. */
  capturePolicy: Schema.Struct({
    version: Schema.Int,
    /** Operation ids whose payloads a projector may record, each with the fields it allowlists. */
    projectors: Schema.Array(Schema.Struct({ operation: Schema.String, fields: Schema.Array(Schema.String) })),
  }),
})
export type ReplayManifest = typeof ReplayManifest.Type

export const ReplayFooter = Schema.Struct({
  kind: Schema.Literal('footer'),
  status: Schema.Literals(['complete', 'incomplete', 'truncated']),
  /** Why a capture is not complete, in terms safe to show: never free text from the session. */
  reason: Schema.optionalKey(Schema.String),
  seq: Schema.Int,
  /** SHA-256 (hex) of the canonical bytes of the lines before the footer: integrity, not authenticity. */
  digest: Schema.String,
})
export type ReplayFooter = typeof ReplayFooter.Type

const sequenced = {
  seq: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Virtual monotonic offset from the manifest's origin (ns): the order is the capture's, not a wall clock's. */
  offsetNanos: Schema.Int,
  source: ReplaySource,
}

/** Records discriminate on `kind` (the plan's vocabulary), not Effect's `_tag`, so a reader names one field. */
const inputRecord = <const Tag extends string, const Fields extends Schema.Struct.Fields>(kind: Tag, fields: Fields) =>
  Schema.Struct({ kind: Schema.tag(kind), ...sequenced, ...fields })

export const ReplayRecordCases = [
  inputRecord('ui-input', {
    /** What the user did, as the surface names it: a key, a paste, a click. Already projected by the surface. */
    input: Schema.Json,
  }),
  inputRecord('witness', {
    /** The message a command's result produced: logged so the player checks it is generated once, never injected. */
    message: Schema.String,
    call: Schema.optionalKey(Identifier),
  }),
  inputRecord('call', {
    call: Identifier,
    operation: Schema.String,
    /** Projected input: only allowlisted fields for a known operation, and failing closed otherwise. */
    input: Schema.Json,
  }),
  inputRecord('result', { call: Identifier, output: Schema.Json }),
  inputRecord('fail', {
    call: Identifier,
    /** The wire error, encoded: the operation's own error arrives inside `OperationFailed`. */
    error: Schema.Json,
  }),
  inputRecord('item', {
    call: Identifier,
    item: Schema.Json,
    /** The resume cursor the transport would resubscribe from, when the operation declares one. */
    cursor: Schema.optionalKey(Schema.String),
  }),
  inputRecord('end', { call: Identifier, reason: Schema.Literals(['completed', 'interrupted', 'lagged']) }),
  inputRecord('cancel', { call: Identifier }),
  inputRecord('tick', { delayMillis: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))) }),
  inputRecord('render', { frame: Schema.Int }),
] as const

export const ReplayRecord = Schema.Union(ReplayRecordCases)
export type ReplayRecord = typeof ReplayRecord.Type

export const ReplayLine = Schema.Union([ReplayManifest, ReplayFooter, ReplayRecord])
export type ReplayLine = typeof ReplayLine.Type

const isRecord = (line: ReplayLine): line is ReplayRecord => line.kind !== 'manifest' && line.kind !== 'footer'

export const manifestOf = (archive: ReadonlyArray<ReplayLine>): ReplayManifest | undefined => {
  const [first] = archive
  return first?.kind === 'manifest' ? first : undefined
}

export const footerOf = (archive: ReadonlyArray<ReplayLine>): ReplayFooter | undefined => {
  const last = archive[archive.length - 1]
  return last?.kind === 'footer' ? last : undefined
}

/** The sequenced records of a validated archive, in file order. */
export const recordsOf = (archive: ReadonlyArray<ReplayLine>): ReadonlyArray<ReplayRecord> => archive.filter(isRecord)
