import type { Migration } from '@notrecode/storage'
import { Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { VersionRow } from './version-contract.ts'

/**
 * The last `--version` read per harness CLI, kept where a one-shot command can find it: `notre doctor` and `notre harness
 * versions` are separate processes, so the inventory's in-memory pass never survived to the next call and every doctor
 * spawned every CLI (qs-release measured 1.7–2.5 s for the probes alone, `copilot --version` 1.7 s of it).
 *
 * A row is only true while the executable still carries the fingerprint it was read at (path, type, size, mtime — the same
 * stamp the in-memory pass compares), so an update that swaps a binary is read again, and `harness versions --refresh`
 * and an update's own verification still probe. It is a rebuildable projection: a read that cannot use it probes.
 */

export const probeMigrations: ReadonlyArray<Migration> = [
  {
    id: '008-ai-accounts-harness-probes',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE ai_harness_probes (
          lookup TEXT NOT NULL,
          provider TEXT NOT NULL,
          executable TEXT NOT NULL,
          fingerprints TEXT NOT NULL,
          shadowed_paths TEXT NOT NULL,
          location TEXT,
          state TEXT NOT NULL,
          read_at INTEGER NOT NULL,
          PRIMARY KEY (lookup, provider)
        )`,
      ),
    ),
  },
]

/** One candidate path and the stamp it carried when the row was read. */
const Fingerprint = Schema.Struct({ path: Schema.String, text: Schema.String })

/** The probed state of a row, as `harness.versions` reports it after the probe (`version` and `rawVersion` optional). */
const ProbedState = Schema.Struct({
  installedState: VersionRow.fields.installedState,
  versionKind: VersionRow.fields.versionKind,
  version: Schema.optionalKey(Schema.String),
  rawVersion: Schema.optionalKey(Schema.String),
  args: Schema.Array(Schema.String),
  observedAt: Schema.Number,
})

/** What a warm read needs to answer without running the CLI: everything but the adapter, owner and registry fields it can recompute. */
export const CachedProbe = Schema.Struct({
  executable: Schema.String,
  fingerprints: Schema.Array(Fingerprint),
  shadowedPaths: Schema.Array(Schema.String),
  location: Schema.NullOr(Schema.Struct({ resolvedPath: Schema.String, realPath: Schema.String })),
  state: ProbedState,
})
export type CachedProbe = typeof CachedProbe.Type

const rowSchema = Schema.Struct({
  lookup: Schema.String,
  provider: Schema.String,
  executable: Schema.String,
  fingerprints: Schema.String,
  shadowed_paths: Schema.String,
  location: Schema.String,
  state: Schema.String,
  read_at: Schema.Number,
})
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(rowSchema))
const decodeFingerprints = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Fingerprint)))
const decodeShadowed = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)))
const decodeLocation = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.NullOr(Schema.Struct({ resolvedPath: Schema.String, realPath: Schema.String }))))
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(ProbedState))
/** A column's JSON text: the caller passes a value this module's own Schemas typed, never a decoded external payload. */
const encodeJson = (value: Schema.Json) => JSON.stringify(value)

/** How many stored rows a home keeps: one per lookup and provider, so the newest lookup wins and old PATHs leave. */
const retentionMs = 30 * 24 * 60 * 60_000

const failure = (cause: { readonly message: string }) => new Error(`the harness version probe cache: ${cause.message}`)

export interface ProbeStore {
  readonly get: (input: { readonly lookup: string; readonly provider: string }) => Effect.Effect<Option.Option<CachedProbe>, Error>
  readonly put: (input: { readonly lookup: string; readonly provider: string; readonly probe: CachedProbe }) => Effect.Effect<void, Error>
}

export const makeProbeStore = (sql: SqlClient.SqlClient): ProbeStore => ({
  get: input =>
    sql`SELECT lookup, provider, executable, fingerprints, shadowed_paths, location, state, read_at
        FROM ai_harness_probes WHERE lookup = ${input.lookup} AND provider = ${input.provider}`.pipe(
      Effect.flatMap(decodeRows),
      Effect.flatMap(rows =>
        Effect.forEach(rows, row =>
          Effect.gen(function* () {
            const fingerprints = yield* decodeFingerprints(row.fingerprints)
            const shadowedPaths = yield* decodeShadowed(row.shadowed_paths)
            const location = yield* decodeLocation(row.location)
            const state = yield* decodeState(row.state)

            return Option.some<CachedProbe>({ executable: row.executable, fingerprints, shadowedPaths, location, state })
          }),
        ).pipe(Effect.map(rows => rows[0] ?? Option.none<CachedProbe>())),
      ),
      Effect.mapError(failure),
      // A row another version wrote reads as no row: the probe runs, and the answer is the same one slower.
      Effect.catch(() => Effect.succeed(Option.none<CachedProbe>())),
    ),
  put: input =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      yield* sql`INSERT OR REPLACE INTO ai_harness_probes
          (lookup, provider, executable, fingerprints, shadowed_paths, location, state, read_at)
        VALUES (${input.lookup}, ${input.provider}, ${input.probe.executable}, ${encodeJson(input.probe.fingerprints)},
          ${encodeJson(input.probe.shadowedPaths)}, ${encodeJson(input.probe.location)}, ${encodeJson(input.probe.state)}, ${now})`
      yield* sql`DELETE FROM ai_harness_probes WHERE read_at < ${now - retentionMs}`
    }).pipe(Effect.mapError(failure)),
})
