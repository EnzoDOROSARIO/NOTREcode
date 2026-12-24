import { type Duration, Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Migration, transaction } from '@notrecode/storage'
import { type SummedAs, UsageHours } from './usage-hours.ts'
import { UsageQuiet, type QuietTimes } from './usage-quiet.ts'

/**
 * `usage_thread_sums`: what all the calls of one thread add up to, one row each. A long thread has a row in `usage_hours` for
 * every hour it worked and model it used, spread over the whole file: hundreds of pages for what an open page asks again and again.
 *
 * Triggers carry every change of an hour over. The hours stored before this table did are added up after the start, a few at a
 * time and while the server is quiet, in the order of thread and hour. `usage_thread_sums_fill` holds the last one added: an hour
 * after it is not in the sums yet, so a read adds it and the triggers leave it alone. Once done, that table is empty for good.
 */

const names = UsageHours.sumNames
const columns = names.join(', ')
const each = (one: (name: string) => string) => names.map(one).join(', ')

const added = (row: 'NEW' | 'OLD') => `NOT EXISTS (SELECT 1 FROM usage_thread_sums_fill WHERE (${row}.thread, ${row}.at) > (thread, at))`

const triggers = [
  `CREATE TRIGGER usage_thread_sums_added AFTER INSERT ON usage_hours WHEN NEW.thread IS NOT NULL AND ${added('NEW')} BEGIN
    UPDATE usage_thread_sums SET ${each(name => `${name} = ${name} + NEW.${name}`)} WHERE thread = NEW.thread;
    INSERT INTO usage_thread_sums (thread, ${columns}, ${UsageHours.unreadColumns}) SELECT NEW.thread, ${each(name => `NEW.${name}`)}, ${UsageHours.unreadZeros} WHERE changes() = 0;
  END`,
  `CREATE TRIGGER usage_thread_sums_changed AFTER UPDATE OF ${columns} ON usage_hours WHEN NEW.thread IS NOT NULL AND ${added('NEW')} BEGIN
    UPDATE usage_thread_sums SET ${each(name => `${name} = ${name} + NEW.${name} - OLD.${name}`)} WHERE thread = NEW.thread;
  END`,
  `CREATE TRIGGER usage_thread_sums_removed AFTER DELETE ON usage_hours WHEN OLD.thread IS NOT NULL AND ${added('OLD')} BEGIN
    UPDATE usage_thread_sums SET ${each(name => `${name} = ${name} - OLD.${name}`)} WHERE thread = OLD.thread;
  END`,
]

const migrations: ReadonlyArray<Migration> = [
  {
    id: '021_usage_thread_sums',
    run: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const statements = [
        `CREATE TABLE usage_thread_sums (
          thread TEXT NOT NULL PRIMARY KEY,
          calls INTEGER NOT NULL,
          model_calls INTEGER NOT NULL,
          input_tokens INTEGER NOT NULL,
          output_tokens INTEGER NOT NULL,
          cached_tokens INTEGER NOT NULL,
          cache_write_tokens INTEGER NOT NULL,
          reasoning_tokens INTEGER NOT NULL,
          cost_micros INTEGER NOT NULL,
          estimated_calls INTEGER NOT NULL,
          timed_calls INTEGER NOT NULL,
          duration_ms INTEGER NOT NULL,
          ttft_calls INTEGER NOT NULL,
          ttft_ms INTEGER NOT NULL,
          decode_ms INTEGER NOT NULL,
          decode_tokens INTEGER NOT NULL,
          missed_new_text INTEGER NOT NULL,
          missed_compaction INTEGER NOT NULL,
          missed_expired INTEGER NOT NULL,
          missed_rewritten INTEGER NOT NULL,
          missed_first_call INTEGER NOT NULL,
          missed_switched INTEGER NOT NULL,
          missed_unclassified INTEGER NOT NULL
        ) WITHOUT ROWID`,
        'CREATE TABLE usage_thread_sums_fill (thread TEXT NOT NULL, at INTEGER NOT NULL)',
        `INSERT INTO usage_thread_sums_fill (thread, at) SELECT '', 0 WHERE EXISTS (SELECT 1 FROM usage_hours)`,
      ]
      yield* Effect.forEach(statements, statement => sql.unsafe(statement), { discard: true })
    }),
  },
  {
    // How long the model wrote, tools left out, on the calls and on both of their sums, and the tokens it wrote in that time: a
    // sum holds calls without a time too, so its `output_tokens` would make the speed too high. Columns are only added, with a
    // constant default, so no stored row is written. The five triggers are made again to sum the new columns.
    id: '023_usage_output_ms',
    run: UsageHours.runStatements([
      ...['usage_hours_counted', 'usage_hours_sealed', 'usage_thread_sums_added', 'usage_thread_sums_changed', 'usage_thread_sums_removed'].map(
        name => `DROP TRIGGER IF EXISTS ${name}`,
      ),
      // Calls already stored keep null: a CLI turn's duration holds its tools, and nobody recorded how long they ran.
      'ALTER TABLE usage_entries ADD COLUMN output_ms INTEGER',
      ...['usage_hours', 'usage_thread_sums'].flatMap(table => [
        `ALTER TABLE ${table} ADD COLUMN output_ms INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE ${table} ADD COLUMN timed_output_tokens INTEGER NOT NULL DEFAULT 0`,
      ]),
      ...UsageHours.triggers,
      ...triggers,
    ]),
  },
]

/** How many hours one step adds up. Each may lie on a page of its own: 25 are about 35 ms of a cold disk on the owner's Mac. */
const addedPerStep = 25

/** Adds up the next hours, in one transaction with the place it reached. Answers false when none are left. */
const buildStep = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const [reached] = yield* sql<{ readonly thread: string; readonly at: number }>`SELECT thread, at FROM usage_thread_sums_fill`
  if (reached === undefined) return false
  const after = sql`(thread, at) > (${reached.thread}, ${reached.at})`
  // The rows of one thread and hour go together: the place cannot say which of them were added.
  const [last] = yield* sql<{ readonly thread: string; readonly at: number }>`SELECT thread, at FROM usage_hours
    WHERE ${after} ORDER BY thread, at LIMIT 1 OFFSET ${addedPerStep - 1}`
  const next = last === undefined ? after : sql.and([after, sql`(thread, at) <= (${last.thread}, ${last.at})`])
  yield* sql`INSERT INTO usage_thread_sums (thread, ${sql.literal(`${columns}, ${UsageHours.unreadColumns}`)})
    SELECT thread, ${sql.literal(`${each(name => `SUM(${name})`)}, ${UsageHours.unreadZeros}`)}
    FROM usage_hours WHERE ${next} GROUP BY thread
    ON CONFLICT (thread) DO UPDATE SET ${sql.literal(each(name => `${name} = ${name} + excluded.${name}`))}`
  yield* last === undefined ? sql`DELETE FROM usage_thread_sums_fill` : sql`UPDATE usage_thread_sums_fill SET thread = ${last.thread}, at = ${last.at}`

  return last !== undefined
}).pipe(transaction)

/** Adds up every thread's hours. Stopped, the next one goes on. */
const build = Effect.fn('usage thread sums build')(function* (options: { readonly pause: Duration.Input }) {
  const sql = yield* SqlClient.SqlClient
  const times: QuietTimes = { longestHoldMs: 0, longestWaitMs: 0 }
  const waiting = yield* sql`SELECT 1 FROM usage_thread_sums_fill`
  if (waiting.length === 0) return times
  let steps = 0
  const buildAll = Effect.gen(function* () {
    yield* UsageQuiet.quietSecond({ ...options, times })
    let more = true
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- the pauses between steps are the point: the server answers in them
    while (more) {
      more = yield* Effect.uninterruptible(UsageQuiet.step(times, buildStep))
      steps++
      yield* UsageQuiet.giveWay({ ...options, times })
    }
  })
  yield* buildAll.pipe(Effect.ensuring(Effect.suspend(() => Effect.logInfo(`usage: threads added up in ${steps} step(s); ${UsageQuiet.told(times)}`))))
  yield* Effect.annotateCurrentSpan({ 'usage.threads.steps': steps, 'usage.threads.longestHoldMs': times.longestHoldMs })

  return times
})

/**
 * The named sums of one thread over all its calls: its row, and while the server still adds up what it stored before, the
 * hours after the place reached and the calls that are in no hour yet.
 */
const ofThread = <Row extends object>(summed: SummedAs, thread: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), sql => {
    const totals = Object.keys(summed)
      .map(name => `COALESCE(SUM("${name}"), 0) AS "${name}"`)
      .join(', ')
    const kept = Object.entries(summed)
      .map(([name, column]) => `${column} AS "${name}"`)
      .join(', ')

    return Effect.map(
      sql<Row>`SELECT ${sql.literal(totals)} FROM (
        SELECT ${sql.literal(kept)} FROM usage_thread_sums WHERE thread = ${thread}
        UNION ALL SELECT ${sql.literal(UsageHours.hourSums(summed))} FROM usage_thread_sums_fill AS reached CROSS JOIN usage_hours
          ON usage_hours.thread = ${thread} AND usage_hours.at > iif(reached.thread < usage_hours.thread, -1, reached.at) AND reached.thread <= usage_hours.thread
        UNION ALL SELECT ${sql.literal(UsageHours.callSums(summed))} FROM usage_hours_fill CROSS JOIN usage_entries
          ON thread = ${thread} AND at >= hour * 3600000 AND at < (hour + 1) * 3600000 AND +id > counted)`,
      rows => rows[0],
    )
  })

/** The kept sums of each thread. */
export class UsageThreadSums {
  static readonly migrations = migrations
  static readonly build = build
  static readonly ofThread = ofThread
}
