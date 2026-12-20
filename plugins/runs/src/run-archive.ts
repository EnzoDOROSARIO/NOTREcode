import { writeColdSegment } from '@notrecode/storage/cold-segments'
import { transaction } from '@notrecode/storage'
import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { JournalError } from './contracts.ts'

/** Every table that holds a run's journal, each keyed by `run_id`: what a prune deletes, so what it archives first. */
const journalTables = ['runs', 'run_activities', 'run_signals', 'run_latched_events', 'run_events', 'run_waits', 'run_records'] as const

const Cell = Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))

/** One journal row exactly as stored, with the table it came from, so a restore can write it back. */
const ArchivedRow = Schema.Struct({ table: Schema.Literals(journalTables), row: Schema.Record(Schema.String, Cell) })

const encodeLine = Schema.encodeEffect(Schema.fromJsonString(ArchivedRow))

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Schema.Record(Schema.String, Cell)))

const RunSummary = Schema.Struct({ run_id: Schema.String, kind: Schema.String, state: Schema.String, updated_at: Schema.Number })

const decodeSummaries = Schema.decodeUnknownEffect(Schema.Array(RunSummary))

const DatabaseFile = Schema.Struct({ file: Schema.String })

const decodeDatabaseFiles = Schema.decodeUnknownEffect(Schema.Array(DatabaseFile))

/** Run ids per `IN (...)`: well under SQLite's bound-parameter limit. */
const selectBatch = 500

const dayOf = (millis: number) => new Date(millis).toISOString().slice(0, 10)

/** What one archive wrote: the segment beside the database, and the runs it holds, for the daily rollup once they are deleted. */
interface ArchivedRuns {
  readonly file: string
  readonly runs: ReadonlyArray<typeof RunSummary.Type>
}

export interface RunArchive {
  /** Writes and verifies one segment holding every journal row of `runIds`, and records it; `null` when they hold none. */
  readonly archive: (runIds: ReadonlyArray<string>) => Effect.Effect<ArchivedRuns | null, JournalError>
  /** Counts deleted runs into `runs_daily` by the day they settled, their kind and their final state. */
  readonly rollup: (runs: ReadonlyArray<typeof RunSummary.Type>) => Effect.Effect<void, JournalError>
}

const failed = (operation: string) => (cause: { readonly message: string }) => new JournalError({ operation, message: cause.message })

const chunks = <A>(items: ReadonlyArray<A>, size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))

/**
 * The run journal's archive under `archive/runs` beside the database file, so a home moved or restored as a whole keeps
 * it. `None` for an in-memory database or a host without a file system: there is nowhere durable to write.
 */
export const makeRunArchive = Effect.fn('run archive make')(function* () {
  const sql = yield* SqlClient.SqlClient
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
  const path = yield* Effect.serviceOption(Path.Path)
  if (Option.isNone(fs) || Option.isNone(path)) return Option.none<RunArchive>()
  const [main] = yield* sql`SELECT file FROM pragma_database_list WHERE name = 'main'`.pipe(Effect.flatMap(decodeDatabaseFiles))
  if (main === undefined || main.file === '') return Option.none<RunArchive>()
  const directory = path.value.join(path.value.dirname(main.file), 'archive', 'runs')

  const archive = (runIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const lines: Array<string> = []
      const runs: Array<typeof RunSummary.Type> = []
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one table and batch at a time keeps the reads short
      for (const table of journalTables)
        // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- as above
        for (const ids of chunks(runIds, selectBatch)) {
          const rows = yield* decodeRows(yield* sql`SELECT * FROM ${sql.literal(table)} WHERE ${sql.in('run_id', ids)}`)
          if (table === 'runs') runs.push(...(yield* decodeSummaries(rows)))
          lines.push(...(yield* Effect.forEach(rows, row => encodeLine({ table, row }))))
        }
      if (lines.length === 0) return null
      const day = dayOf(yield* Clock.currentTimeMillis)
      const segment = yield* writeColdSegment({ directory: path.value.join(directory, day.slice(0, 7)), name: `runs-${day}`, lines })
      const file = path.value.relative(directory, segment.file)
      yield* sql`INSERT INTO run_archive_segments (file, run_ids, rows, sha256, bytes, archived_at)
        VALUES (${file}, ${JSON.stringify(runIds)}, ${segment.rows}, ${segment.sha256}, ${segment.bytes}, ${yield* Clock.currentTimeMillis})
        ON CONFLICT (file) DO NOTHING`
      const archived: ArchivedRuns = { file, runs }

      return archived
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs.value),
      Effect.provideService(Path.Path, path.value),
      Effect.mapError(failed('archive')),
      Effect.withSpan('run archive', { attributes: { runs: runIds.length } }),
    )

  const rollup = (runs: ReadonlyArray<typeof RunSummary.Type>) =>
    transaction(
      Effect.forEach(
        runs,
        run => sql`INSERT INTO runs_daily (day, kind, state, runs) VALUES (${dayOf(run.updated_at)}, ${run.kind}, ${run.state}, 1)
          ON CONFLICT (day, kind, state) DO UPDATE SET runs = runs + 1`,
        { discard: true },
      ),
    ).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(failed('rollup')), Effect.withSpan('run archive rollup'))

  const made: RunArchive = { archive, rollup }

  return Option.some(made)
})
