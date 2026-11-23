import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { Effect, Option, Schema, type Scope } from 'effect'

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
  plan_identity: Schema.String,
  plan_manifest: Schema.String,
  epoch: Schema.Number,
  output: Schema.NullOr(Schema.String),
})
export type RunRow = typeof RunRow.Type

const ActivityRow = Schema.Struct({ result: Schema.String })
const SignalRow = Schema.Struct({ signal_id: Schema.String, kind: Schema.String, payload: Schema.String })
export type SignalRow = typeof SignalRow.Type
const EpochRow = Schema.Struct({ epoch: Schema.Number })

const decodeRun = Schema.decodeUnknownSync(RunRow)
const decodeActivity = Schema.decodeUnknownSync(ActivityRow)
const decodeSignal = Schema.decodeUnknownSync(SignalRow)
const decodeEpoch = Schema.decodeUnknownSync(EpochRow)

export interface NewRun {
  readonly runId: string
  readonly input: string
  readonly snapshot: string
  readonly planIdentity: string
  readonly planManifest: string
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
  readonly repin: (options: {
    readonly runId: string
    readonly epoch: number
    readonly planIdentity: string
    readonly planManifest: string
  }) => Effect.Effect<void, JournalError | StaleEpoch>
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

const schema = `
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  input TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  plan_identity TEXT NOT NULL,
  plan_manifest TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  output TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS activities (
  run_id TEXT NOT NULL,
  key TEXT NOT NULL,
  result TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  committed_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS signals (
  run_id TEXT NOT NULL,
  signal_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  consumed_at INTEGER,
  PRIMARY KEY (run_id, signal_id)
) WITHOUT ROWID;
`

export interface JournalOptions {
  readonly path: string
  /** `FULL` survives power loss; `NORMAL` (WAL) survives process crashes, which is what kill -9 tests. */
  readonly synchronous?: 'FULL' | 'NORMAL'
}

export const openJournal = (options: JournalOptions): Effect.Effect<RunJournal, JournalError, Scope.Scope> =>
  Effect.gen(function* () {
    const database = yield* Effect.acquireRelease(
      Effect.try({
        try: () => {
          const opened = new DatabaseSync(options.path)
          opened.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = ${options.synchronous ?? 'FULL'}; PRAGMA busy_timeout = 5000;`)
          opened.exec(schema)
          return opened
        },
        catch: cause => new JournalError({ operation: 'open', message: String(cause) }),
      }),
      opened => Effect.sync(() => opened.close()),
    )

    const sql = <A>(operation: string, run: () => A) => Effect.try({ try: run, catch: cause => new JournalError({ operation, message: String(cause) }) })

    const statements = {
      insertRun: database.prepare('INSERT OR IGNORE INTO runs (run_id, input, snapshot, plan_identity, plan_manifest, updated_at) VALUES (?, ?, ?, ?, ?, ?)'),
      loadRun: database.prepare('SELECT run_id, input, snapshot, plan_identity, plan_manifest, epoch, output FROM runs WHERE run_id = ?'),
      claim: database.prepare('UPDATE runs SET epoch = epoch + 1, updated_at = ? WHERE run_id = ? RETURNING epoch'),
      saveSnapshot: database.prepare('UPDATE runs SET snapshot = ?, output = ?, updated_at = ? WHERE run_id = ? AND epoch = ?'),
      repin: database.prepare('UPDATE runs SET plan_identity = ?, plan_manifest = ?, updated_at = ? WHERE run_id = ? AND epoch = ?'),
      findActivity: database.prepare('SELECT result FROM activities WHERE run_id = ? AND key = ?'),
      commitActivity: database.prepare(
        'INSERT INTO activities (run_id, key, result, epoch, committed_at) SELECT ?, ?, ?, ?, ? WHERE (SELECT epoch FROM runs WHERE run_id = ?) = ?',
      ),
      recordSignal: database.prepare('INSERT OR IGNORE INTO signals (run_id, signal_id, kind, payload, received_at) VALUES (?, ?, ?, ?, ?)'),
      pendingSignals: database.prepare('SELECT signal_id, kind, payload FROM signals WHERE run_id = ? AND consumed_at IS NULL ORDER BY received_at, signal_id'),
      consumeSignal: database.prepare(
        'UPDATE signals SET consumed_at = ? WHERE run_id = ? AND signal_id = ? AND (SELECT epoch FROM runs WHERE run_id = ?) = ?',
      ),
    }

    const fenced = (runId: string, epoch: number, operation: string, write: () => { readonly changes: number | bigint }) =>
      Effect.flatMap(sql(operation, write), result => (Number(result.changes) === 0 ? Effect.fail(new StaleEpoch({ runId, epoch })) : Effect.void))

    const now = (): SQLInputValue => Date.now()

    const journal: RunJournal = {
      createRun: run =>
        sql('createRun', () => Number(statements.insertRun.run(run.runId, run.input, run.snapshot, run.planIdentity, run.planManifest, now()).changes) > 0),
      loadRun: runId =>
        sql('loadRun', () => {
          const row = statements.loadRun.get(runId)
          return row === undefined ? Option.none() : Option.some(decodeRun(row))
        }),
      claim: runId => sql('claim', () => decodeEpoch(statements.claim.get(now(), runId)).epoch),
      saveSnapshot: options =>
        fenced(options.runId, options.epoch, 'saveSnapshot', () =>
          statements.saveSnapshot.run(options.snapshot, options.output ?? null, now(), options.runId, options.epoch),
        ),
      repin: options =>
        fenced(options.runId, options.epoch, 'repin', () =>
          statements.repin.run(options.planIdentity, options.planManifest, now(), options.runId, options.epoch),
        ),
      findActivity: (runId, key) =>
        sql('findActivity', () => {
          const row = statements.findActivity.get(runId, key)
          return row === undefined ? Option.none() : Option.some(decodeActivity(row).result)
        }),
      commitActivity: options =>
        fenced(options.runId, options.epoch, 'commitActivity', () =>
          statements.commitActivity.run(options.runId, options.key, options.result, options.epoch, now(), options.runId, options.epoch),
        ),
      recordSignal: options =>
        sql('recordSignal', () => Number(statements.recordSignal.run(options.runId, options.signalId, options.kind, options.payload, now()).changes) > 0),
      pendingSignals: runId => sql('pendingSignals', () => statements.pendingSignals.all(runId).map(row => decodeSignal(row))),
      consumeSignal: options =>
        fenced(options.runId, options.epoch, 'consumeSignal', () =>
          statements.consumeSignal.run(now(), options.runId, options.signalId, options.runId, options.epoch),
        ),
    }
    return journal
  })
