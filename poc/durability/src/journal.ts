import type { PinRef } from '@maocode/kernel'
import { Clock, Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'

export class JournalError extends Schema.TaggedError<JournalError>()('JournalError', {
  operation: Schema.String,
  message: Schema.String,
}) {}

/** A driver whose claim was superseded (another process resumed the run) tried to write. Fencing, not a lease. */
export class StaleEpoch extends Schema.TaggedError<StaleEpoch>()('StaleEpoch', {
  runId: Schema.String,
  epoch: Schema.Number,
}) {}

const RunRow = Schema.Struct({
  run_id: Schema.String,
  input: Schema.String,
  snapshot: Schema.String,
  pin_identity: Schema.String,
  pin_plugins: Schema.fromJsonString(Schema.Array(Schema.String)),
  epoch: Schema.Number,
  output: Schema.NullOr(Schema.String),
})
export type RunRow = typeof RunRow.Type

const ActivityRow = Schema.Struct({ result: Schema.String })
const SignalRow = Schema.Struct({ signal_id: Schema.String, kind: Schema.String, payload: Schema.String })
export type SignalRow = typeof SignalRow.Type
const EpochRow = Schema.Struct({ epoch: Schema.Number })

const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(RunRow))
const decodeActivities = Schema.decodeUnknownEffect(Schema.Array(ActivityRow))
const decodeSignals = Schema.decodeUnknownEffect(Schema.Array(SignalRow))
const decodeEpochs = Schema.decodeUnknownEffect(Schema.NonEmptyArray(EpochRow))

export interface NewRun {
  readonly runId: string
  readonly input: string
  readonly snapshot: string
  readonly pin: PinRef
}

export interface RunJournal {
  /** False when the run already exists: `runs.start` is idempotent on `runId`. */
  readonly createRun: (run: NewRun) => Effect.Effect<boolean, JournalError>
  readonly loadRun: (runId: string) => Effect.Effect<Option.Option<RunRow>, JournalError>
  /** Takes ownership of a run for one drive. Every later write is fenced on the returned epoch. */
  readonly claim: (runId: string) => Effect.Effect<number, JournalError>
  readonly saveSnapshot: (options: {
    readonly runId: string
    readonly epoch: number
    readonly snapshot: string
    readonly output?: string
  }) => Effect.Effect<void, JournalError | StaleEpoch>
  readonly repin: (options: { readonly runId: string; readonly epoch: number; readonly pin: PinRef }) => Effect.Effect<void, JournalError | StaleEpoch>
  readonly findActivity: (runId: string, key: string) => Effect.Effect<Option.Option<string>, JournalError>
  readonly commitActivity: (options: {
    readonly runId: string
    readonly epoch: number
    readonly key: string
    readonly result: string
  }) => Effect.Effect<void, JournalError | StaleEpoch>
  /** At-least-once delivery collapses here: a signal id is recorded once. */
  readonly recordSignal: (options: {
    readonly runId: string
    readonly signalId: string
    readonly kind: string
    readonly payload: string
  }) => Effect.Effect<boolean, JournalError>
  readonly pendingSignals: (runId: string) => Effect.Effect<ReadonlyArray<SignalRow>, JournalError>
  readonly consumeSignal: (options: {
    readonly runId: string
    readonly epoch: number
    readonly signalId: string
  }) => Effect.Effect<void, JournalError | StaleEpoch>
}

const schema = [
  `CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  input TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  pin_identity TEXT NOT NULL,
  pin_plugins TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  output TEXT,
  updated_at INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS activities (
  run_id TEXT NOT NULL,
  key TEXT NOT NULL,
  result TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  committed_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, key)
) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS signals (
  run_id TEXT NOT NULL,
  signal_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  consumed_at INTEGER,
  PRIMARY KEY (run_id, signal_id)
) WITHOUT ROWID`,
]

export interface JournalOptions {
  /** `FULL` survives power loss; `NORMAL` (WAL) survives process crashes, which is what kill -9 tests. */
  readonly synchronous?: 'FULL' | 'NORMAL'
}

/** Runs on the `SqlClient` in context: one sqlite file per journal, WAL and busy timeout come from the client layer. */
export const openJournal = (options: JournalOptions = {}): Effect.Effect<RunJournal, JournalError, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    const query =
      (operation: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, JournalError, R> =>
        Effect.mapError(effect, cause => new JournalError({ operation, message: String(cause) }))

    yield* query('open')(
      Effect.andThen(
        sql.unsafe(`PRAGMA synchronous = ${options.synchronous ?? 'FULL'}`),
        Effect.forEach(schema, statement => sql.unsafe(statement), { discard: true }),
      ),
    )

    /** A fenced write `RETURNING` no row matched a superseded epoch (or a missing run). */
    const fenced = <E, R>(runId: string, epoch: number, operation: string, write: Effect.Effect<ReadonlyArray<unknown>, E, R>) =>
      Effect.flatMap(query(operation)(write), rows => (rows.length === 0 ? Effect.fail(new StaleEpoch({ runId, epoch })) : Effect.void))

    const now = Clock.currentTimeMillis

    const journal: RunJournal = {
      createRun: run =>
        query('createRun')(
          Effect.flatMap(
            now,
            at => sql`INSERT OR IGNORE INTO runs (run_id, input, snapshot, pin_identity, pin_plugins, updated_at)
              VALUES (${run.runId}, ${run.input}, ${run.snapshot}, ${run.pin.identity}, ${JSON.stringify(run.pin.plugins)}, ${at}) RETURNING run_id`,
          ).pipe(Effect.map(rows => rows.length > 0)),
        ),
      loadRun: runId =>
        query('loadRun')(
          sql`SELECT run_id, input, snapshot, pin_identity, pin_plugins, epoch, output FROM runs WHERE run_id = ${runId}`.pipe(
            Effect.flatMap(decodeRuns),
            Effect.map(rows => Option.fromUndefinedOr(rows[0])),
          ),
        ),
      claim: runId =>
        query('claim')(
          Effect.flatMap(now, at => sql`UPDATE runs SET epoch = epoch + 1, updated_at = ${at} WHERE run_id = ${runId} RETURNING epoch`).pipe(
            Effect.flatMap(decodeEpochs),
            Effect.map(rows => rows[0].epoch),
          ),
        ),
      saveSnapshot: options =>
        fenced(
          options.runId,
          options.epoch,
          'saveSnapshot',
          Effect.flatMap(
            now,
            at => sql`UPDATE runs SET snapshot = ${options.snapshot}, output = ${options.output ?? null}, updated_at = ${at}
              WHERE run_id = ${options.runId} AND epoch = ${options.epoch} RETURNING run_id`,
          ),
        ),
      repin: options =>
        fenced(
          options.runId,
          options.epoch,
          'repin',
          Effect.flatMap(
            now,
            at => sql`UPDATE runs SET pin_identity = ${options.pin.identity}, pin_plugins = ${JSON.stringify(options.pin.plugins)}, updated_at = ${at}
              WHERE run_id = ${options.runId} AND epoch = ${options.epoch} RETURNING run_id`,
          ),
        ),
      findActivity: (runId, key) =>
        query('findActivity')(
          sql`SELECT result FROM activities WHERE run_id = ${runId} AND key = ${key}`.pipe(
            Effect.flatMap(decodeActivities),
            Effect.map(rows => Option.map(Option.fromUndefinedOr(rows[0]), row => row.result)),
          ),
        ),
      commitActivity: options =>
        fenced(
          options.runId,
          options.epoch,
          'commitActivity',
          Effect.flatMap(
            now,
            at => sql`INSERT INTO activities (run_id, key, result, epoch, committed_at)
              SELECT ${options.runId}, ${options.key}, ${options.result}, ${options.epoch}, ${at}
              WHERE (SELECT epoch FROM runs WHERE run_id = ${options.runId}) = ${options.epoch} RETURNING run_id`,
          ),
        ),
      recordSignal: options =>
        query('recordSignal')(
          Effect.flatMap(
            now,
            at => sql`INSERT OR IGNORE INTO signals (run_id, signal_id, kind, payload, received_at)
              VALUES (${options.runId}, ${options.signalId}, ${options.kind}, ${options.payload}, ${at}) RETURNING signal_id`,
          ).pipe(Effect.map(rows => rows.length > 0)),
        ),
      pendingSignals: runId =>
        query('pendingSignals')(
          sql`SELECT signal_id, kind, payload FROM signals WHERE run_id = ${runId} AND consumed_at IS NULL ORDER BY received_at, signal_id`.pipe(
            Effect.flatMap(decodeSignals),
          ),
        ),
      consumeSignal: options =>
        fenced(
          options.runId,
          options.epoch,
          'consumeSignal',
          Effect.flatMap(
            now,
            at => sql`UPDATE signals SET consumed_at = ${at} WHERE run_id = ${options.runId} AND signal_id = ${options.signalId}
              AND (SELECT epoch FROM runs WHERE run_id = ${options.runId}) = ${options.epoch} RETURNING signal_id`,
          ),
        ),
    }
    return journal
  })
