import type { Migration } from '@maocode/storage'
import { ParticipantRef } from '@maocode/threads/contracts'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { IntegrationEntry, IntegrationPhases, IntegrationStatus, IntegrationStorageFailure } from './contracts.ts'

/**
 * One row per entry, plus the invariant the queue exists for: **one running batch per target**, enforced by SQLite so it
 * holds across processes (`integration_batches`, one row per target). `claimBatch` inserts that row first, so a second
 * process never starts a second landing there, then claims up to `batchSize` entries of the target at once.
 */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-integration-entries',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`CREATE TABLE integration_entries (
          id TEXT PRIMARY KEY,
          thread TEXT NOT NULL,
          project TEXT NOT NULL,
          base TEXT NOT NULL,
          target TEXT NOT NULL,
          status TEXT NOT NULL,
          run_id TEXT,
          description TEXT,
          requested_by TEXT NOT NULL,
          enqueued_at INTEGER NOT NULL,
          started_at INTEGER,
          settled_at INTEGER,
          check_run_id TEXT,
          conflicts TEXT NOT NULL,
          note TEXT
        )`,
        sql`CREATE INDEX integration_entries_by_target ON integration_entries (target, status, enqueued_at)`,
      ).pipe(
        Effect.andThen(sql`CREATE INDEX integration_entries_by_thread ON integration_entries (thread, enqueued_at)`),
        // The one-landing-per-target invariant: a second `running` row for a target cannot exist, in any process.
        Effect.andThen(sql`CREATE UNIQUE INDEX integration_one_running ON integration_entries (target) WHERE status = 'running'`),
        Effect.asVoid,
      ),
    ),
  },
  {
    id: '002-integration-attempts',
    // A moved base no longer settles the entry failed: the attempts counter bounds the requeues instead.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      sql`ALTER TABLE integration_entries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`.pipe(Effect.asVoid),
    ),
  },
  {
    id: '003-integration-failed-checks',
    // What failed last, so a refusal names the check without opening the receipt and a flake stays visible on the entry.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      sql`ALTER TABLE integration_entries ADD COLUMN failed_checks TEXT NOT NULL DEFAULT '[]'`.pipe(Effect.asVoid),
    ),
  },
  {
    id: '004-integration-batches',
    // A batch runs several entries of one target at once, so the one-row-per-target invariant moves to its own table.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`DROP INDEX IF EXISTS integration_one_running`,
        sql`CREATE TABLE integration_batches (target TEXT PRIMARY KEY, started_at INTEGER NOT NULL)`,
      ).pipe(Effect.andThen(sql`CREATE INDEX integration_entries_by_run ON integration_entries (run_id)`), Effect.asVoid),
    ),
  },
  {
    id: '005-integration-phases',
    // What each phase of a landing took, so "what takes the time from zero to landed" has an answer on the row itself.
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      sql`ALTER TABLE integration_entries ADD COLUMN phases TEXT NOT NULL DEFAULT '{}'`.pipe(Effect.asVoid),
    ),
  },
]

const storageFailure = (cause: { readonly message: string }) =>
  new IntegrationStorageFailure({
    message: `integration entries could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

const Row = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  project: Schema.String,
  base: Schema.String,
  target: Schema.String,
  status: IntegrationStatus,
  attempts: Schema.Number,
  run_id: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  requested_by: Schema.String,
  enqueued_at: Schema.Number,
  started_at: Schema.NullOr(Schema.Number),
  settled_at: Schema.NullOr(Schema.Number),
  check_run_id: Schema.NullOr(Schema.String),
  conflicts: Schema.String,
  failed_checks: Schema.String,
  note: Schema.NullOr(Schema.String),
  phases: Schema.String,
})
type Row = typeof Row.Type

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

/** `requested_by`, `conflicts`, `failed_checks` and `phases` are JSON text so a row stays readable; all decode through their Schemas. */
const toEntry = (row: Row) =>
  Effect.gen(function* () {
    const requestedBy = yield* decodeJson(row.requested_by).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ParticipantRef)))
    const conflicts = yield* decodeJson(row.conflicts).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.String))))
    const failedChecks = yield* decodeJson(row.failed_checks).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.String))))
    const phases = yield* decodeJson(row.phases).pipe(Effect.flatMap(Schema.decodeUnknownEffect(IntegrationPhases)))
    return {
      id: row.id,
      thread: row.thread,
      project: row.project,
      base: row.base,
      target: row.target,
      status: row.status,
      attempts: row.attempts,
      runId: row.run_id,
      description: row.description,
      requestedBy,
      enqueuedAt: row.enqueued_at,
      startedAt: row.started_at,
      settledAt: row.settled_at,
      checkRunId: row.check_run_id,
      conflicts: [...conflicts],
      failedChecks: [...failedChecks],
      note: row.note,
      phases,
    } satisfies IntegrationEntry
  })

export interface EntryFilter {
  readonly thread?: string | undefined
  readonly target?: string | undefined
  readonly status?: ReadonlyArray<IntegrationStatus> | undefined
  readonly limit?: number | undefined
}

export const makeEntryStore = (sql: SqlClient.SqlClient) => {
  const read = (rows: Effect.Effect<ReadonlyArray<Row>, unknown>) =>
    rows.pipe(
      Effect.flatMap(rows => Effect.forEach(rows, toEntry)),
      Effect.mapError(error => storageFailure({ message: error instanceof Error ? error.message : String(error) })),
    )

  const insert = (entry: IntegrationEntry) =>
    sql`INSERT INTO integration_entries (id, thread, project, base, target, status, attempts, run_id, description, requested_by, enqueued_at,
        started_at, settled_at, check_run_id, conflicts, failed_checks, note, phases)
      VALUES (${entry.id}, ${entry.thread}, ${entry.project}, ${entry.base}, ${entry.target}, ${entry.status}, ${entry.attempts}, ${entry.runId},
        ${entry.description}, ${JSON.stringify(entry.requestedBy)}, ${entry.enqueuedAt}, ${entry.startedAt}, ${entry.settledAt},
        ${entry.checkRunId}, ${JSON.stringify(entry.conflicts)}, ${JSON.stringify(entry.failedChecks)}, ${entry.note},
        ${JSON.stringify(entry.phases ?? {})})`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  const get = (id: string) => Effect.map(read(sql`SELECT * FROM integration_entries WHERE id = ${id}`), rows => rows[0])

  /**
   * The entries whose id starts with `prefix`, oldest first. The pattern is literal (a uuid has no `%`/`_`, and an
   * escaped one still does not), so a caller cannot widen it.
   */
  const matching = (prefix: string) =>
    read(
      sql`SELECT * FROM integration_entries WHERE id LIKE ${`${prefix.replace(/[\\%_]/g, match => `\\${match}`)}%`} ESCAPE '\\'
        ORDER BY enqueued_at, rowid LIMIT 10`,
    )

  const list = (filter: EntryFilter) =>
    read(
      sql`SELECT * FROM integration_entries WHERE ${sql.and([
        ...(filter.thread === undefined ? [] : [sql`thread = ${filter.thread}`]),
        ...(filter.target === undefined ? [] : [sql`target = ${filter.target}`]),
        ...(filter.status === undefined ? [] : [sql.in('status', filter.status)]),
        sql`1 = 1`,
      ])} ORDER BY enqueued_at, rowid LIMIT ${filter.limit ?? 100}`,
    )

  /** The entry a thread still has in flight (`queued` or `running`), if any: enqueue is idempotent on it. */
  const active = (thread: string) =>
    Effect.map(
      read(
        sql`SELECT * FROM integration_entries WHERE thread = ${thread} AND status IN ('queued', 'running')
          ORDER BY enqueued_at DESC, rowid DESC LIMIT 1`,
      ),
      rows => rows[0],
    )

  const targetsWithQueued = () =>
    sql<{ readonly target: string }>`SELECT DISTINCT target FROM integration_entries WHERE status = 'queued'`.pipe(
      Effect.map(rows => rows.map(row => row.target)),
      Effect.mapError(storageFailure),
    )

  const running = () => read(sql`SELECT * FROM integration_entries WHERE status = 'running' ORDER BY enqueued_at, rowid`)

  /**
   * Claims up to `limit` queued entries of `target`, oldest first, unless a batch already runs there. The batch row is
   * inserted first: its primary key is the invariant, so a second process reads an empty claim instead of racing. The
   * whole claim is one transaction, so a claim never sits half-written: either the batch row and its entries are both
   * there, or neither is. A batch that found nothing queued clears its own row here, and the rows come back in the
   * selected order (`enqueued_at, rowid`) rather than in whatever order SQLite returned the `UPDATE`.
   */
  const claimBatch = (target: string, limit: number, now: number) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          const claimed = yield* sql<{ readonly target: string }>`INSERT INTO integration_batches (target, started_at) VALUES (${target}, ${now})
            ON CONFLICT (target) DO NOTHING RETURNING target`
          if (claimed.length === 0) return [] satisfies ReadonlyArray<IntegrationEntry>
          const selected = (yield* sql<{ readonly id: string }>`SELECT id FROM integration_entries
              WHERE target = ${target} AND status = 'queued' ORDER BY enqueued_at, rowid LIMIT ${limit}`).map(row => row.id)
          if (selected.length === 0) {
            yield* sql`DELETE FROM integration_batches WHERE target = ${target}`
            return [] satisfies ReadonlyArray<IntegrationEntry>
          }
          const updated = yield* read(
            sql`UPDATE integration_entries SET status = 'running', started_at = ${now}, attempts = attempts + 1
              WHERE ${sql.in('id', selected)} RETURNING *`,
          )
          const byId = new Map(updated.map(row => [row.id, row]))
          return selected.flatMap(id => {
            const row = byId.get(id)
            return row === undefined ? [] : [row]
          })
        }),
      )
      .pipe(Effect.mapError(storageFailure))

  /**
   * Frees the target once its batch ended, so the next claim can start. A target with a `running` entry is not ended:
   * the pump releases on an empty claim too, and a loser of the claim race must not free the batch its winner runs.
   */
  const releaseBatch = (target: string) =>
    sql`DELETE FROM integration_batches WHERE target = ${target} AND NOT EXISTS (
      SELECT 1 FROM integration_entries WHERE integration_entries.target = integration_batches.target AND status = 'running'
    )`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  /** Batches a dead process left behind: a target row whose entries are all settled is released at boot. */
  const releaseStale = () =>
    sql`DELETE FROM integration_batches WHERE NOT EXISTS (
      SELECT 1 FROM integration_entries WHERE integration_entries.target = integration_batches.target AND status = 'running'
    )`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  const setRunIds = (ids: ReadonlyArray<string>, runId: string) =>
    sql`UPDATE integration_entries SET run_id = ${runId} WHERE status = 'running' AND ${sql.in('id', ids)}`.pipe(Effect.asVoid, Effect.mapError(storageFailure))

  /** Settles one entry once: a replay, or a second process, settles nothing twice. */
  const settle = (input: {
    readonly id: string
    readonly status: IntegrationStatus
    readonly note: string | null
    readonly conflicts: ReadonlyArray<string>
    readonly checkRunId: string | null
    readonly failedChecks?: ReadonlyArray<string> | undefined
    /** What the landing spent per phase: the one write this settle already does carries it, no other. */
    readonly phases?: IntegrationPhases | undefined
    readonly now: number
  }) =>
    read(
      sql`UPDATE integration_entries SET status = ${input.status}, note = ${input.note}, conflicts = ${JSON.stringify([...input.conflicts])},
        failed_checks = COALESCE(${input.failedChecks === undefined ? null : JSON.stringify([...input.failedChecks])}, failed_checks),
        check_run_id = ${input.checkRunId}, settled_at = ${input.now},
        phases = COALESCE(${input.phases === undefined ? null : JSON.stringify(input.phases)}, phases)
        WHERE id = ${input.id} AND status IN ('queued', 'running')
        RETURNING *`,
    ).pipe(Effect.map(rows => rows[0]))

  /**
   * Puts a running entry back in line without spending another attempt yet (the claim counts it). The row keeps its `enqueued_at`, so a requeued entry
   * does not jump ahead of the entries that were already waiting, and its run id is cleared so the next claim starts a
   * fresh run. A replay, or a second process, requeues nothing twice.
   */
  const requeue = (input: { readonly id: string; readonly note: string | null }) =>
    read(
      sql`UPDATE integration_entries SET status = 'queued', started_at = NULL, settled_at = NULL,
        note = ${input.note}
        WHERE id = ${input.id} AND status = 'running'
        RETURNING *`,
    ).pipe(Effect.map(rows => rows[0]))

  return { insert, get, matching, list, active, targetsWithQueued, running, claimBatch, releaseBatch, releaseStale, setRunIds, requeue, settle }
}
