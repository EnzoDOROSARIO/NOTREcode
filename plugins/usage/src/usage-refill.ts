import { Array, type Duration, Effect, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Migration, transaction } from '@notrecode/storage'
import { readColdSegmentParts } from '@notrecode/storage/cold-segments'
import { UsageHours } from './usage-hours.ts'
import { UsageQuiet, type QuietTimes } from './usage-quiet.ts'

/**
 * The days archived before the sums kept thread and participant get them back: their calls are read from the archive files,
 * which stay as they are, added up again, and take the place of the day's old sums in `usage_hourly`. Only when both agree
 * to the last token and micro-dollar: a day that differs keeps its old sums.
 *
 * One transaction replaces one day, so a server that stops halfway goes on with the days still in `usage_hourly`. It keeps
 * the rows it replaces, every column of them, in `usage_replaced_hourly` and `usage_replaced_hours`: `putBack` returns a day
 * to exactly those, and `usage_put_back_days` then keeps the filling away from it.
 */

const migrations: ReadonlyArray<Migration> = [
  {
    id: '024_usage_replaced_days',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      // The columns of the table each one keeps rows of, whatever they are by now.
      yield* sql`CREATE TABLE usage_replaced_hourly AS SELECT * FROM usage_hourly WHERE 0`
      yield* sql`CREATE TABLE usage_replaced_hours AS SELECT * FROM usage_hours WHERE 0`
      yield* sql`CREATE TABLE usage_put_back_days (day TEXT NOT NULL PRIMARY KEY) WITHOUT ROWID`
    }),
  },
]

const { keyColumns, callAmounts } = UsageHours
const sumColumns = Object.keys(callAmounts)
/** The columns of an archived line that the sums read. */
const lineColumns = [
  ...keyColumns,
  'at',
  'model_calls',
  'input_tokens',
  'output_tokens',
  'cached_tokens',
  'cache_write_tokens',
  'reasoning_tokens',
  'cost_micros',
  'measured',
  'duration_ms',
  'ttft_ms',
  'output_ms',
  'cache_misses',
]
/** Every column of `usage_hours`, the two unread ones too: a day comes back with what they held. */
const hourColumns = ['at', ...keyColumns, ...sumColumns, UsageHours.unreadColumns].join(', ')
/** The two unread sums have no default, and a new row holds 0 there. */
const unread = Object.fromEntries(UsageHours.unreadColumns.split(', ').map(column => [column, 0]))
/** What the old sums kept too, so what has to agree: they know neither how long the model wrote nor why a cache was missed. */
const comparedColumns = sumColumns.filter(column => column !== 'output_ms' && column !== 'timed_output_tokens' && !column.startsWith('missed_'))

const HourRow = Schema.Struct({
  at: Schema.Number,
  provider: Schema.String,
  model: Schema.String,
  /** The old sums have none. */
  participant: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Schema.String),
  account: Schema.NullOr(Schema.String),
  project: Schema.NullOr(Schema.String),
  purpose: Schema.NullOr(Schema.String),
  outcome: Schema.String,
  source: Schema.NullOr(Schema.String),
  /** The sums, in the order of `sumColumns`. */
  sums: Schema.fromJsonString(Schema.Array(Schema.Number)),
})
type HourRow = typeof HourRow.Type
const decodeHours = Schema.decodeUnknownEffect(Schema.Array(HourRow))
const decodeSegments = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ file: Schema.String, rows: Schema.Number, sha256: Schema.String })))
const decodeDays = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ day: Schema.String })))

const sumsOf = (amounts: ReadonlyArray<string>) => `json_array(${amounts.map(amount => `SUM(${amount})`).join(', ')}) AS sums`

/** Adds up a JSON array of archived lines; each line is taken apart once. */
const sumLines = `WITH calls AS MATERIALIZED (SELECT ${lineColumns.map(column => `value ->> '$.${column}' AS ${column}`).join(', ')} FROM json_each(?))
  SELECT at - at % 3600000 AS at, ${keyColumns.join(', ')}, ${sumsOf(Object.values(callAmounts))}
  FROM calls GROUP BY at - at % 3600000, ${keyColumns.join(', ')}`

/** Every sum a day has now: the old ones, and those of calls archived for that day after the sums kept their threads. */
const keptOfDay = `SELECT at, ${keyColumns.join(', ')}, ${sumsOf(sumColumns)}
  FROM (SELECT at, ${keyColumns.join(', ')}, ${sumColumns.join(', ')} FROM (${UsageHours.unnamedHours}) WHERE hour >= ? AND hour < ?
    UNION ALL SELECT at, ${keyColumns.join(', ')}, ${sumColumns.join(', ')} FROM usage_hours WHERE at >= ? AND at < ?)
  GROUP BY at, ${keyColumns.join(', ')}`

const added = (left: ReadonlyArray<number>, right: ReadonlyArray<number>) => left.map((sum, index) => sum + (right[index] ?? 0))

/** The rows added up under one key each. */
const merged = (rows: ReadonlyArray<HourRow>, keyOf: (row: HourRow) => string) => {
  const byKey = new Map<string, HourRow>()
  for (const row of rows) {
    const key = keyOf(row)
    const known = byKey.get(key)
    byKey.set(key, known === undefined ? row : { ...known, sums: added(known.sums, row.sums) })
  }

  return byKey
}
const wholeKey = (row: HourRow) => JSON.stringify([row.at, ...keyColumns.map(column => row[column])])

/**
 * What each account spent on a day, as one text to compare: by all that the old sums kept, hours aside, because the oldest
 * of them put a whole day at midnight.
 */
const spentByAccount = (rows: ReadonlyArray<HourRow>) => {
  const compared = comparedColumns.map(column => sumColumns.indexOf(column))
  const keyOf = (row: HourRow) => JSON.stringify([row.provider, row.model, row.project ?? '', row.purpose ?? 'other', row.outcome, row.source ?? ''])
  const accounts = Map.groupBy(rows, row => row.account ?? '')

  return new Map(
    globalThis.Array.from(accounts, ([account, own]) => [
      account,
      JSON.stringify(
        globalThis.Array.from(merged(own, keyOf), ([key, row]) => [key, ...compared.map(index => row.sums[index])]).toSorted(([left], [right]) =>
          String(left) < String(right) ? -1 : 1,
        ),
      ),
    ]),
  )
}

/**
 * The name each archived account goes by today, or `undefined` when the day's sums differ. The archive keeps the name a call
 * was stored under; an account renamed since then is the one that spent exactly the same.
 */
const accountNames = (archived: ReadonlyArray<HourRow>, kept: ReadonlyArray<HourRow>): ReadonlyMap<string, string> | undefined => {
  const left = spentByAccount(kept)
  const names = new Map<string, string>()
  const renamed: Array<readonly [string, string]> = []
  for (const [account, spent] of spentByAccount(archived)) {
    if (left.get(account) !== spent) renamed.push([account, spent])
    else {
      names.set(account, account)
      left.delete(account)
    }
  }
  for (const [account, spent] of renamed) {
    const same = [...left].filter(([, other]) => other === spent)
    const [only] = same
    if (only === undefined || same.length > 1 || account === '' || only[0] === '') return undefined
    names.set(account, only[0])
    left.delete(only[0])
  }

  return left.size === 0 ? names : undefined
}

const dayMs = 86_400_000
/** About 5 ms of a slow, busy machine; 250 lines took up to 26 ms there. */
const linesPerStep = 100
const insertedPerStatement = 200

/** What a filling did so far, for its one line at the end: a stopped one tells it too. */
interface Progress extends QuietTimes {
  readonly filled: Array<string>
  readonly left: Array<{ readonly day: string; readonly reason: string }>
}

interface RefillOptions {
  readonly directory: string
  readonly pause: Duration.Input
}

/** The days whose old sums can be replaced, the newest first: a person looks at last month before the one before it. Not one a person put back. */
const daysToFill = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient

  return yield* decodeDays(
    yield* sql`SELECT day FROM (${sql.literal(UsageHours.prunedDays)}) AS pruned
      WHERE EXISTS (SELECT 1 FROM usage_hourly WHERE hour >= pruned.day AND hour < pruned.day || 'U')
        AND NOT EXISTS (SELECT 1 FROM usage_put_back_days AS back WHERE back.day = pruned.day) ORDER BY day DESC`,
  )
})

/** The sums of a day's archived calls, a few lines at a time with a pause after each. */
const sumsOfDay = Effect.fn('usage refill day read')(function* (options: RefillOptions & { readonly day: string; readonly progress: Progress }) {
  const sql = yield* SqlClient.SqlClient
  const path = yield* Path.Path
  const segments = yield* decodeSegments(yield* sql`SELECT file, rows, sha256 FROM usage_archive_segments WHERE day = ${options.day} ORDER BY first_id`)
  const rows: Array<HourRow> = []
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one file at a time bounds memory
  for (const segment of segments) {
    const parts = yield* readColdSegmentParts({ ...segment, file: path.join(options.directory, segment.file), linesPerPart: linesPerStep })
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the pauses between steps are the point: the server answers in them
    for (const lines of parts) {
      yield* UsageQuiet.giveWay({ pause: options.pause, times: options.progress })
      const summed = Effect.suspend(() => sql.unsafe(sumLines, [`[${lines().join(',')}]`]))
      rows.push(...(yield* UsageQuiet.step(options.progress, Effect.flatMap(summed, decodeHours))))
    }
  }

  const sums = [...merged(rows, wholeKey).values()]
  // Writing the day waits for the disk: it gets a turn of its own.
  yield* UsageQuiet.giveWay({ pause: options.pause, times: options.progress })

  return sums
})

const startOf = (day: string) => Date.parse(`${day}T00:00:00.000Z`)

/** What a day has now, account by account, as one text: equal before and after a pause, nothing touched the day in it. */
const stateOfDay = Effect.fnUntraced(function* (day: string) {
  const sql = yield* SqlClient.SqlClient
  const start = startOf(day)

  return JSON.stringify([
    yield* sql.unsafe(
      `SELECT account, COUNT(*) AS hours, ${sumsOf(sumColumns)} FROM (${UsageHours.unnamedHours}) WHERE hour >= ? AND hour < ? GROUP BY account`,
      [day, `${day}U`],
    ),
    yield* sql.unsafe(`SELECT account, COUNT(*) AS hours, ${sumsOf(sumColumns)} FROM usage_hours WHERE at >= ? AND at < ? GROUP BY account`, [
      start,
      start + dayMs,
    ]),
  ])
})

/** A day restored meanwhile has none left, and is counted already. */
const hasOldSums = Effect.fnUntraced(function* (day: string) {
  const sql = yield* SqlClient.SqlClient

  return (yield* sql`SELECT 1 FROM usage_hourly WHERE hour >= ${day} AND hour < ${`${day}U`} LIMIT 1`).length > 0
})

/** The rows that take the place of a day's old ones, unless the archive adds up to something else. */
const comparedDay = Effect.fnUntraced(function* (day: string, archived: ReadonlyArray<HourRow>) {
  const sql = yield* SqlClient.SqlClient
  if (!(yield* hasOldSums(day))) return 'restored'
  const start = startOf(day)
  const state = yield* stateOfDay(day)
  const kept = yield* decodeHours(yield* sql.unsafe(keptOfDay, [day, `${day}U`, start, start + dayMs]))
  const names = accountNames(archived, kept)
  if (names === undefined) return 'left'

  return {
    state,
    rows: archived.map(({ sums, ...row }) => ({
      ...row,
      account: row.account === null ? null : (names.get(row.account) ?? row.account),
      ...Object.fromEntries(sumColumns.map((column, index) => [column, sums[index]])),
      ...unread,
    })),
  }
})

/** Puts compared rows in the place of a day's old ones, which it keeps. A day that changed since the comparison stays as it is. */
const replaceDay = (day: string, compared: { readonly state: string; readonly rows: ReadonlyArray<Omit<HourRow, 'sums'>> }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const start = startOf(day)
    if (!(yield* hasOldSums(day))) return 'restored'
    if ((yield* stateOfDay(day)) !== compared.state) return 'it changed while it was compared, the next start tries it again'
    yield* sql`INSERT INTO usage_replaced_hourly SELECT * FROM usage_hourly WHERE hour >= ${day} AND hour < ${`${day}U`}`
    yield* sql`INSERT INTO usage_replaced_hours (${sql.literal(hourColumns)}) SELECT ${sql.literal(hourColumns)} FROM usage_hours WHERE at >= ${start} AND at < ${start + dayMs}`
    yield* sql`DELETE FROM usage_hourly WHERE hour >= ${day} AND hour < ${`${day}U`}`
    yield* sql`DELETE FROM usage_hours WHERE at >= ${start} AND at < ${start + dayMs}`
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one transaction, a bounded number of values in each statement
    for (const batch of Array.chunksOf(compared.rows, insertedPerStatement)) yield* sql`INSERT INTO usage_hours ${sql.insert(batch)}`

    return 'filled'
  }).pipe(transaction)

/** Compares a day in one step and replaces it in the next, so neither holds the server for both. */
const fillDay = Effect.fnUntraced(function* (options: RefillOptions & { readonly day: string; readonly progress: Progress }) {
  const { day, progress } = options
  const sums = yield* sumsOfDay(options)
  const compared = yield* UsageQuiet.step(progress, comparedDay(day, sums))
  if (compared === 'restored') return
  if (compared === 'left') return void progress.left.push({ day, reason: 'its archive adds up to something else' })
  yield* UsageQuiet.giveWay({ pause: options.pause, times: progress })
  yield* Effect.uninterruptible(
    Effect.map(UsageQuiet.step(progress, replaceDay(day, compared)), outcome => {
      if (outcome === 'filled') progress.filled.push(day)
      else if (outcome !== 'restored') progress.left.push({ day, reason: outcome })
    }),
  )
})

/** The replaced days that `days` names, a day or a month, the oldest first. */
const replacedDays = Effect.fnUntraced(function* (days: string) {
  const sql = yield* SqlClient.SqlClient

  return yield* decodeDays(
    yield* sql`SELECT DISTINCT substr(hour, 1, 10) AS day FROM usage_replaced_hourly WHERE substr(hour, 1, ${days.length}) = ${days} ORDER BY day`,
  )
})

const whatDaySpent = `SELECT ${sumsOf(comparedColumns)}`

/** Gives a replaced day the rows it had before, unless it counts other calls by now: those are in no kept row. */
const putDayBack = (day: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const start = startOf(day)
    const hours = sql`at >= ${start} AND at < ${start + dayMs}`
    const pruned = yield* sql`SELECT 1 FROM (${sql.literal(UsageHours.prunedDays)}) WHERE day = ${day}`
    if (pruned.length === 0) return 'its calls were restored since, and count it now'
    const compared = sql.literal(comparedColumns.join(', '))
    const spent = yield* sql<{ readonly sums: string }>`${sql.literal(whatDaySpent)} FROM usage_hours WHERE ${hours}
      UNION ${sql.literal(whatDaySpent)} FROM (SELECT ${compared} FROM usage_replaced_hourly WHERE substr(hour, 1, 10) = ${day}
        UNION ALL SELECT ${compared} FROM usage_replaced_hours WHERE ${hours})`
    if (spent.length !== 1) return 'it counts calls that were added since'
    yield* sql`DELETE FROM usage_hours WHERE ${hours}`
    yield* sql`INSERT INTO usage_hourly SELECT * FROM usage_replaced_hourly WHERE substr(hour, 1, 10) = ${day}`
    yield* sql`INSERT INTO usage_hours (${sql.literal(hourColumns)}) SELECT ${sql.literal(hourColumns)} FROM usage_replaced_hours WHERE ${hours}`
    yield* sql`DELETE FROM usage_replaced_hourly WHERE substr(hour, 1, 10) = ${day}`
    yield* sql`DELETE FROM usage_replaced_hours WHERE ${hours}`
    yield* sql`INSERT INTO usage_put_back_days (day) VALUES (${day})`

    return undefined
  }).pipe(transaction)

/** Puts the replaced days that `days` names back, one transaction each, and answers which ones stayed as they are and why. */
const putBack = Effect.fn('usage put back')(function* (days: string) {
  const back: Array<string> = []
  const left: Array<{ readonly day: string; readonly reason: string }> = []
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one day after the other: the server answers in between
  for (const { day } of yield* replacedDays(days)) {
    const reason = yield* putDayBack(day)
    if (reason === undefined) back.push(day)
    else left.push({ day, reason })
    yield* Effect.yieldNow
  }

  return { days: back, left }
})

/** The one line a filling ends with, stopped or not. */
const summary = ({ filled, left, ...times }: Progress) =>
  [
    `usage archive: ${filled.length} old day(s) count by thread and participant again`,
    left.length === 0
      ? 'none keeps its old sums'
      : `${left.length} keep their old sums (${left.map(({ day, reason }) => `${day}: ${reason}`).join('; ')}); \`notre usage restore <month>\` counts a month again from its calls`,
    UsageQuiet.told(times),
  ].join('; ')

/**
 * Fills every day it can, and names the ones whose old sums stay with the reason. An interruption takes effect at once and
 * leaves whole days: the one being read keeps its old sums, the one being written is finished first.
 */
const refill = Effect.fn('usage refill')(function* (options: RefillOptions) {
  const progress: Progress = { filled: [], left: [], longestHoldMs: 0, longestWaitMs: 0 }
  const days = yield* daysToFill
  if (days.length === 0) return progress
  const fillAll = Effect.gen(function* () {
    yield* UsageQuiet.quietSecond({ pause: options.pause, times: progress })
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- one day after the other keeps one day in memory
    for (const { day } of days) {
      yield* fillDay({ ...options, day, progress }).pipe(
        Effect.catchTag(['ColdSegmentInvalid', 'SchemaError'], error => Effect.sync(() => progress.left.push({ day, reason: error.message }))),
      )
      yield* UsageQuiet.giveWay({ pause: options.pause, times: progress })
    }
  })
  yield* fillAll.pipe(Effect.ensuring(Effect.suspend(() => (progress.left.length === 0 ? Effect.logInfo : Effect.logWarning)(summary(progress)))))
  yield* Effect.annotateCurrentSpan({
    'usage.refill.filled': progress.filled.length,
    'usage.refill.left': progress.left.length,
    'usage.refill.longestHoldMs': progress.longestHoldMs,
    'usage.refill.longestWaitMs': progress.longestWaitMs,
  })

  return progress
})

/** The filling of the days archived without their threads, and the way back from it. */
export class UsageRefill {
  static readonly migrations = migrations
  static readonly days = daysToFill
  static readonly run = refill
  static readonly putBack = putBack
}
