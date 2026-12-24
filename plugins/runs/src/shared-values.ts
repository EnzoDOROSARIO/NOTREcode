import { type Migration, transaction } from '@notrecode/storage'
import { calmPause } from '@notrecode/storage/calm-pause'
import { earlierServersGoneIn } from '@notrecode/storage/repeated-pass'
import { Clock, Duration, Effect, Record, Schema } from 'effect'
import { SqlClient, type SqlError } from 'effect/sql'
import { RunStates } from './contracts.ts'
import { ListForm } from './storage-contracts.ts'

type Json = typeof Schema.Json.Type

/**
 * The fields of a run record that say the same thing run after run: the plugins loaded when it started, and the tools a
 * model step was given. Measured 2026-12-24 on a busy home: 19,426 runs held 134 distinct plugin lists in 148 MB. A
 * record holds at most one of them. No other field is shared: a value no run names any more is kept.
 */
const sharedFields = ['plugins', 'tools'] as const

/** A value shorter than this stays in its record: a reference would save next to nothing. */
const sharedFrom = 512

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json))

/** What a row keeps: the record's data, and its shared field apart when it holds one. */
interface StoredRecord {
  readonly data: Json
  readonly shared: { readonly field: string; readonly value: string } | null
}

type SharedField = (typeof sharedFields)[number]

const without = (data: { readonly [name: string]: Json }, field: SharedField): Json => Record.remove<string, Json, SharedField>(data, field)

/** A record as its row keeps it: `data` without the shared field, and that field's JSON text apart. */
export const splitRecord = (data: Json): StoredRecord => {
  if (!isObject(data)) return { data, shared: null }
  for (const field of sharedFields) {
    const held = data[field]
    if (held === undefined || held === null || typeof held !== 'object') continue
    const value = JSON.stringify(held)
    if (value.length < sharedFrom) continue
    return { data: without(data, field), shared: { field, value } }
  }
  return { data, shared: null }
}

/** A `run_records` row's whole data, its shared field back in place. */
export const wholeRecord = `CASE WHEN shared_id IS NULL THEN data
  ELSE json_set(data, '$.' || shared_field, json((SELECT value FROM run_shared_values WHERE id = shared_id))) END`

/** A `runs` row's plugin list from the table of distinct ones; null when the row still holds its own. */
export const sharedPin = '(SELECT plugins FROM run_pins WHERE identity = runs.pin_identity)'

/** Whether new rows name a shared list, as an SQL condition: true once a server that runs with `runs.shareLists` said so, for every process. */
export const listsStoredOnce = "(SELECT form FROM run_list_storage WHERE id = 1) = 'once'"

const prepare = (...texts: ReadonlyArray<string>) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => Effect.forEach(texts, text => sql.unsafe(text), { discard: true }))

const migrationId = '031-run-shared-values'

/** Adds the new form beside the old one and uses it nowhere: rows change form only once `runs.shareLists` is on (`keepLists`). */
export const sharedValueMigrations: ReadonlyArray<Migration> = [
  {
    id: migrationId,
    run: prepare(
      'CREATE TABLE run_shared_values (id INTEGER PRIMARY KEY, value TEXT NOT NULL UNIQUE)',
      'CREATE TABLE run_pins (identity TEXT PRIMARY KEY, plugins TEXT NOT NULL)',
      'ALTER TABLE run_records ADD COLUMN shared_field TEXT',
      'ALTER TABLE run_records ADD COLUMN shared_id INTEGER',
      `CREATE TABLE run_list_storage (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        form TEXT NOT NULL,
        records_to INTEGER NOT NULL,
        runs_to INTEGER NOT NULL
      )`,
      "INSERT INTO run_list_storage (id, form, records_to, runs_to) VALUES (1, 'perRun', 0, 0)",
    ),
  },
]

/** When the first conversion may start: a server from before the migration finds a moved list missing. */
export const conversionAllowedIn = earlierServersGoneIn({ plugin: 'runs', id: migrationId })

/** Rowids one read looks through, and the rows it answers at most. */
const windowRows = 256
const batchRows = 32

/** Time after which a step commits what it has and leaves the rest to the next one; one more row may still finish. */
const stepMillis = 15

/**
 * Steps between two copies of the write-ahead log into the file by this connection: left to SQLite, one copy of 32 MB
 * lands in somebody's commit. A server copies it on a thread of its own and sets `wal_autocheckpoint` to 0; copying here
 * as well held it 291 times for up to 67 ms (copy of the owner's database, 2026-12-25).
 */
const stepsPerCopy = 8

const decodeState = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      form: ListForm,
      records_to: Schema.Number,
      runs_to: Schema.Number,
      newest_record: Schema.Number,
      newest_run: Schema.Number,
      ever_shared: Schema.Number,
    }),
  ),
)

/** Which form the lists are kept in, and how many rows the conversion has not looked at yet. */
export const listStorage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [row] = yield* decodeState(
    // whole-table-read: EXISTS stops at the first row.
    yield* sql`SELECT form, records_to, runs_to, COALESCE((SELECT MAX(rowid) FROM run_records), 0) AS newest_record,
      COALESCE((SELECT MAX(rowid) FROM runs), 0) AS newest_run,
      EXISTS (SELECT 1 FROM run_shared_values) OR EXISTS (SELECT 1 FROM run_pins) AS ever_shared FROM run_list_storage WHERE id = 1`,
  )
  // Compacting the database numbers its rows again from 1: a mark past the last row says so, and the walk starts over.
  // While no list was ever shared, every row is in its own form already and there is nothing to walk.
  const settled = row.form === 'perRun' && row.ever_shared === 0
  const from = (mark: number, newest: number) => (settled ? newest : mark > newest ? 0 : mark)
  const recordsFrom = from(row.records_to, row.newest_record)
  const runsFrom = from(row.runs_to, row.newest_run)

  return {
    form: row.form,
    records: { from: recordsFrom, newest: row.newest_record },
    runs: { from: runsFrom, newest: row.newest_run },
    recordsLeft: row.newest_record - recordsFrom,
    runsLeft: row.newest_run - runsFrom,
  }
})

/** From now on lists are kept in `form`; every row is looked at again. */
const storeListsAs = Effect.fnUntraced(function* (form: ListForm) {
  const sql = yield* SqlClient.SqlClient
  yield* sql`UPDATE run_list_storage SET form = ${form}, records_to = 0, runs_to = 0 WHERE id = 1`
})

const decodeRecordRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ rowid: Schema.Number, data: Schema.fromJsonString(Schema.Json), text: Schema.String })),
)
const decodeRowids = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ rowid: Schema.Number })))

/** One row to rewrite: its place, and the statements that do it. Each one changes nothing when the row changed since it was read. */
interface Rewrite {
  readonly rowid: number
  readonly write: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient>
}

/**
 * Written under its own rowid, deleted first: an UPDATE that shortens a row leaves its page half empty. Measured
 * 2026-12-24 on 19,979 run records: 82.6 MiB, 50.1 after an UPDATE alone, 4.1 after this.
 */
const recordOnce = (row: { readonly rowid: number; readonly data: Json; readonly text: string }): Rewrite | null => {
  const { data, shared } = splitRecord(row.data)
  if (shared === null) return null

  return {
    rowid: row.rowid,
    write: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT OR IGNORE INTO run_shared_values (value) VALUES (${shared.value})`
      const held = yield* sql`DELETE FROM run_records WHERE rowid = ${row.rowid} AND shared_id IS NULL AND data = ${row.text} RETURNING run_id, name, at`
      for (const record of held)
        yield* sql`INSERT INTO run_records (rowid, run_id, name, at, data, shared_field, shared_id)
          SELECT ${row.rowid}, ${record['run_id']}, ${record['name']}, ${record['at']}, ${JSON.stringify(data)}, ${shared.field}, id
          FROM run_shared_values WHERE value = ${shared.value}`
    }),
  }
}

const recordWhole = (rowid: number): Rewrite => ({
  rowid,
  write: Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    sql =>
      sql`UPDATE run_records SET data = ${sql.literal(wholeRecord)}, shared_field = NULL, shared_id = NULL WHERE rowid = ${rowid} AND shared_id IS NOT NULL`,
  ),
})

/** Only a run that ended, and only when its list is the one its identity names: a row that says otherwise keeps its own. */
const runOnce = (rowid: number): Rewrite => ({
  rowid,
  write: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const still = sql`rowid = ${rowid} AND state IN ${sql.in(RunStates.terminal)} AND pin_plugins != '[]'`
    yield* sql`INSERT OR IGNORE INTO run_pins (identity, plugins) SELECT pin_identity, pin_plugins FROM runs WHERE ${still}`
    const held = yield* sql`DELETE FROM runs WHERE ${still} AND pin_plugins = ${sql.literal(sharedPin)} RETURNING rowid AS rowid, *`
    for (const run of held) yield* sql`INSERT INTO runs ${sql.insert({ ...run, pin_plugins: '[]' })}`
  }),
})

const runWhole = (rowid: number): Rewrite => ({
  rowid,
  write: Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    sql => sql`UPDATE runs SET pin_plugins = COALESCE(${sql.literal(sharedPin)}, pin_plugins) WHERE rowid = ${rowid} AND pin_plugins = '[]'`,
  ),
})

/** What the next step may change, and the last rowid it settles when it does all of it. */
const nextRows = Effect.fnUntraced(function* (table: 'run_records' | 'runs', form: ListForm, walk: { readonly from: number; readonly newest: number }) {
  const sql = yield* SqlClient.SqlClient
  const end = Math.min(walk.from + windowRows, walk.newest)
  const within = sql`rowid > ${walk.from} AND rowid <= ${end}`
  const settles = (rows: ReadonlyArray<{ readonly rowid: number }>) => (rows.length < batchRows ? end : (rows.at(-1)?.rowid ?? end))
  if (table === 'run_records' && form === 'once') {
    const rows = yield* decodeRecordRows(
      yield* sql`SELECT rowid AS rowid, data, data AS text FROM run_records WHERE ${within} AND octet_length(data) >= ${sharedFrom} AND shared_id IS NULL
        ORDER BY rowid LIMIT ${batchRows}`,
    )

    return { to: settles(rows), rewrites: rows.flatMap(row => recordOnce(row) ?? []) }
  }
  if (table === 'run_records') {
    const rows = yield* decodeRowids(
      yield* sql`SELECT rowid AS rowid FROM run_records WHERE ${within} AND shared_id IS NOT NULL ORDER BY rowid LIMIT ${batchRows}`,
    )

    return { to: settles(rows), rewrites: rows.map(row => recordWhole(row.rowid)) }
  }
  if (form === 'once') {
    const rows = yield* decodeRowids(
      yield* sql`SELECT rowid AS rowid FROM runs WHERE ${within} AND state IN ${sql.in(RunStates.terminal)} AND pin_plugins != '[]' ORDER BY rowid LIMIT ${batchRows}`,
    )

    return { to: settles(rows), rewrites: rows.map(row => runOnce(row.rowid)) }
  }
  const rows = yield* decodeRowids(yield* sql`SELECT rowid AS rowid FROM runs WHERE ${within} AND pin_plugins = '[]' ORDER BY rowid LIMIT ${batchRows}`)

  return { to: settles(rows), rewrites: rows.map(row => runWhole(row.rowid)) }
})

const decodeForm = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ form: ListForm })))

interface ConvertOptions {
  /** The shortest pause between two steps; each is followed by at least five times what it took, longer while the server is busy. */
  readonly pause: Duration.Input
  /** Stops after the step that passes it; without one, only when every row is done. */
  readonly budget?: Duration.Input
}

/**
 * Brings the rows that are there into the form `run_list_storage` names, oldest first: the records, then the runs. The
 * mark moves in the transaction that rewrites the rows, so a walk cut anywhere goes on from its last step, in any
 * process, and a row reads the same before and after its own. Answers how many rows it rewrote.
 */
const convertLists = Effect.fn('runs convert lists')(function* (options: ConvertOptions) {
  const sql = yield* SqlClient.SqlClient
  const pause = Duration.toMillis(options.pause)
  const until = options.budget === undefined ? Infinity : (yield* Clock.currentTimeMillis) + Duration.toMillis(options.budget)
  let rewritten = 0
  let steps = 0
  let longestMs = 0

  // Each step commits before the next one starts, and the pause between them is the point.
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one transaction at a time
  while (true) {
    const state = yield* listStorage
    const table = state.recordsLeft > 0 ? 'run_records' : 'runs'
    if ((state.recordsLeft === 0 && state.runsLeft === 0) || (yield* Clock.currentTimeMillis) >= until) break
    const { to, rewrites } = yield* nextRows(table, state.form, table === 'runs' ? state.runs : state.records)
    yield* Effect.yieldNow
    const started = yield* Clock.currentTimeMillis
    const wrote = yield* transaction(
      Effect.gen(function* () {
        // `keepLists` in another process may have changed the form since the rows were read.
        const [now] = yield* decodeForm(yield* sql`SELECT form FROM run_list_storage WHERE id = 1`)
        if (now?.form !== state.form) return 0
        let count = 0
        for (const row of rewrites) {
          if (count > 0 && (yield* Clock.currentTimeMillis) - started >= stepMillis) break
          yield* row.write
          count += 1
        }
        const left = rewrites[count]
        const mark = left === undefined ? to : left.rowid - 1
        yield* table === 'runs'
          ? sql`UPDATE run_list_storage SET runs_to = ${mark} WHERE id = 1`
          : sql`UPDATE run_list_storage SET records_to = ${mark} WHERE id = 1`

        return count
      }),
    )
    const took = (yield* Clock.currentTimeMillis) - started
    longestMs = Math.max(longestMs, took)
    rewritten += wrote
    steps += 1
    if (steps % stepsPerCopy === 0) {
      yield* Effect.yieldNow
      const [log] = yield* sql<{ readonly wal_autocheckpoint: number }>`PRAGMA wal_autocheckpoint`
      if (log?.wal_autocheckpoint !== 0) yield* Effect.ignore(sql`PRAGMA wal_checkpoint(PASSIVE)`)
    }
    // Most windows of a finished table need nothing: they cost a read, not a pause.
    yield* rewrites.length === 0 ? Effect.sleep(1) : calmPause(Math.max(pause, took * 5))
  }
  yield* Effect.annotateCurrentSpan({ rewritten, steps, longestMs })
  if (rewritten > 0)
    yield* Effect.logInfo(
      `runs: ${rewritten} rows now keep their plugin and tool lists in the form asked for; the longest step held the database ${longestMs} ms`,
    )

  return rewritten
})

/** Keeps lists in `form` from now on and brings the rows that are there to it, as far as `budget` allows. */
export const keepLists = Effect.fnUntraced(function* (form: ListForm, options: ConvertOptions) {
  if ((yield* listStorage).form !== form) yield* storeListsAs(form)

  return yield* convertLists(options)
})
