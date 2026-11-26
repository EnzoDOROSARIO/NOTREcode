import type { Migration } from '@maocode/storage-sqlite'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { CheckRun, ChecksStorageFailure } from './contracts.ts'

/** One row per receipt; the receipt itself is JSON decoded through the contract, so a hand-edited row cannot enter. */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-check-runs',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.andThen(
        sql`CREATE TABLE project_check_runs (
          id TEXT PRIMARY KEY,
          thread_id TEXT,
          started_at INTEGER NOT NULL,
          run TEXT NOT NULL
        )`,
        sql`CREATE INDEX project_check_runs_thread ON project_check_runs (thread_id, started_at DESC)`,
      ).pipe(Effect.asVoid),
    ),
  },
]

const RunJson = Schema.fromJsonString(CheckRun)
const decodeRun = Schema.decodeUnknownEffect(RunJson)
const encodeRun = Schema.encodeEffect(RunJson)

const storageFailure = (cause: { readonly message: string }) =>
  new ChecksStorageFailure({
    message: `check receipts could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

export const makeRunStore = (sql: SqlClient.SqlClient, historyLimit: number) => {
  const decodeAll = (rows: ReadonlyArray<{ readonly run: string }>) => Effect.forEach(rows, row => decodeRun(row.run))

  const save = (run: CheckRun) =>
    Effect.flatMap(encodeRun(run), json =>
      sql.withTransaction(
        Effect.andThen(
          sql`INSERT INTO project_check_runs (id, thread_id, started_at, run) VALUES (${run.id}, ${run.threadId}, ${run.startedAt}, ${json})`,
          sql`DELETE FROM project_check_runs WHERE thread_id IS ${run.threadId} AND id NOT IN (
            SELECT id FROM project_check_runs WHERE thread_id IS ${run.threadId} ORDER BY started_at DESC, rowid DESC LIMIT ${historyLimit})`,
        ),
      ),
    ).pipe(Effect.asVoid, Effect.mapError(storageFailure))

  const list = (threadId: string | null, limit: number) =>
    sql<{ readonly run: string }>`SELECT run FROM project_check_runs WHERE thread_id IS ${threadId} ORDER BY started_at DESC, rowid DESC LIMIT ${limit}`.pipe(
      Effect.flatMap(decodeAll),
      Effect.mapError(storageFailure),
    )

  const get = (id: string) =>
    sql<{ readonly run: string }>`SELECT run FROM project_check_runs WHERE id = ${id}`.pipe(
      Effect.flatMap(decodeAll),
      Effect.map(runs => Option.fromUndefinedOr(runs[0])),
      Effect.mapError(storageFailure),
    )

  /** The receipt ids starting with `prefix`, newest first: what a command resolves a copied prefix against. */
  const matching = (prefix: string) =>
    sql<{ readonly run: string }>`SELECT run FROM project_check_runs WHERE id >= ${prefix} AND id < ${`${prefix}\uffff`}
      ORDER BY started_at DESC, rowid DESC LIMIT 10`.pipe(
      Effect.flatMap(decodeAll),
      Effect.map(runs => runs.map(run => run.id)),
      Effect.mapError(storageFailure),
    )

  return { save, list, get, matching }
}
