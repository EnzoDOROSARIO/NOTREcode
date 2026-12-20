import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { archiveUsage, planUsageArchive, restoreUsage } from '../src/usage-archive.ts'
import { sqlUsageStore } from '../src/index.ts'

const now = Date.UTC(2026, 11, 20, 12)
const window = { olderThanDays: 30, now }

const insert = (call: { readonly at: number; readonly model: string; readonly cost: number; readonly durationMs?: number; readonly account?: string }) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    sql => sql`INSERT INTO usage_entries (provider, model, participant, thread, input_tokens, output_tokens, cached_tokens, cost_micros, measured, at, account,
      outcome, duration_ms) VALUES ('anthropic', ${call.model}, 'agent:a', 'th-1', 10, 5, 2, ${call.cost}, 1, ${call.at}, ${call.account ?? null}, 'succeeded',
      ${call.durationMs ?? null})`,
  )

const rows = Effect.flatMap(SqlClient.SqlClient, sql => sql`SELECT id, model, at, cost_micros, duration_ms, account FROM usage_entries ORDER BY id`)
const daily = Effect.flatMap(
  SqlClient.SqlClient,
  sql => sql`SELECT day, model, account, calls, cost_micros, input_tokens, timed_calls, duration_ms, duration_max_ms FROM usage_daily ORDER BY day, model`,
)

const seeded = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* insert({ at: Date.UTC(2026, 9, 5, 8), model: 'opus', cost: 100, durationMs: 400 })
  yield* insert({ at: Date.UTC(2026, 9, 5, 9), model: 'opus', cost: 50, durationMs: 900 })
  yield* insert({ at: Date.UTC(2026, 9, 5, 10), model: 'haiku', cost: 3, account: 'claude-work' })
  yield* insert({ at: Date.UTC(2026, 10, 19, 23), model: 'opus', cost: 7 })
  yield* insert({ at: Date.UTC(2026, 10, 20, 1), model: 'opus', cost: 11 })
  yield* insert({ at: Date.UTC(2026, 11, 19), model: 'opus', cost: 13 })

  return { fs, directory: path.join(yield* fs.makeTempDirectoryScoped(), 'archive', 'usage') }
})

const database = Layer.provideMerge(sqlUsageStore, SqliteClient.layer({ filename: ':memory:' }))

describe('usage archive', () => {
  it.effect('a dry run lists the old days and writes nothing; the archive rolls them up and keeps every call', () =>
    Effect.gen(function* () {
      const { fs, directory } = yield* seeded
      const before = yield* rows
      const plan = yield* planUsageArchive(window)
      assert.deepStrictEqual(plan, {
        cutoff: Date.UTC(2026, 10, 20),
        days: [
          { day: '2026-10-05', rows: 3, rollupRows: 2 },
          { day: '2026-11-19', rows: 1, rollupRows: 1 },
        ],
        rows: 4,
        rollupRows: 3,
      })
      assert.deepStrictEqual(yield* daily, [])
      assert.isFalse(yield* fs.exists(directory))

      const archived = yield* archiveUsage({ ...window, directory })
      assert.deepStrictEqual(
        archived.map(day => [day.day, day.rows, day.file.startsWith(`${day.day.slice(0, 7)}/${day.day}-`)]),
        [
          ['2026-10-05', 3, true],
          ['2026-11-19', 1, true],
        ],
      )
      assert.deepStrictEqual(yield* daily, [
        {
          day: '2026-10-05',
          model: 'haiku',
          account: 'claude-work',
          calls: 1,
          cost_micros: 3,
          input_tokens: 10,
          timed_calls: 0,
          duration_ms: 0,
          duration_max_ms: 0,
        },
        {
          day: '2026-10-05',
          model: 'opus',
          account: '',
          calls: 2,
          cost_micros: 150,
          input_tokens: 20,
          timed_calls: 2,
          duration_ms: 1300,
          duration_max_ms: 900,
        },
        { day: '2026-11-19', model: 'opus', account: '', calls: 1, cost_micros: 7, input_tokens: 10, timed_calls: 0, duration_ms: 0, duration_max_ms: 0 },
      ])
      assert.deepStrictEqual(yield* rows, before)
      assert.deepStrictEqual(yield* archiveUsage({ ...window, directory }), [])
      assert.deepStrictEqual((yield* planUsageArchive(window)).days, [])

      yield* insert({ at: Date.UTC(2026, 9, 5, 11), model: 'opus', cost: 1, durationMs: 1000 })
      assert.deepStrictEqual((yield* planUsageArchive(window)).days, [{ day: '2026-10-05', rows: 1, rollupRows: 1 }])
      assert.deepStrictEqual(
        (yield* archiveUsage({ ...window, directory })).map(day => [day.day, day.rows]),
        [['2026-10-05', 1]],
      )
      assert.deepInclude((yield* daily)[1], { model: 'opus', calls: 3, cost_micros: 151, duration_ms: 2300, duration_max_ms: 1000 })
    }).pipe(Effect.provide([database, NodeServices.layer])),
  )

  it.effect('two passes at once archive and count each day once', () =>
    Effect.gen(function* () {
      const { directory } = yield* seeded
      const [left, right] = yield* Effect.all([archiveUsage({ ...window, directory }), archiveUsage({ ...window, directory })], { concurrency: 'unbounded' })
      assert.deepStrictEqual([...left, ...right].map(day => day.day).toSorted(), ['2026-10-05', '2026-11-19'])
      const archived = [...left, ...right].reduce((sum, day) => sum + day.rows, 0)
      assert.strictEqual(
        (yield* daily).reduce((sum, row) => sum + Number(row.calls), 0),
        archived,
      )
    }).pipe(Effect.provide([database, NodeServices.layer])),
  )

  it.effect('a restore puts a month back under the same ids, once, and refuses a segment that does not verify', () =>
    Effect.gen(function* () {
      const { fs, directory } = yield* seeded
      const sql = yield* SqlClient.SqlClient
      const before = yield* rows
      yield* archiveUsage({ ...window, directory })
      // What a later deletion step would do; this test owns its database.
      yield* sql`DELETE FROM usage_entries WHERE at < ${Date.UTC(2026, 10, 1)}`
      assert.lengthOf(yield* rows, 3)
      assert.deepStrictEqual(yield* restoreUsage({ month: '2026-10', directory }), { segments: 1, rows: 3, restored: 3 })
      assert.deepStrictEqual(yield* rows, before)
      assert.deepStrictEqual(yield* restoreUsage({ month: '2026-10', directory }), { segments: 1, rows: 3, restored: 0 })
      assert.deepStrictEqual(yield* restoreUsage({ month: '2026-09', directory }), { segments: 0, rows: 0, restored: 0 })

      yield* sql`DELETE FROM usage_entries WHERE at < ${Date.UTC(2026, 10, 1)}`
      const [month] = yield* fs.readDirectory(directory)
      const [file] = yield* fs.readDirectory(`${directory}/${month}`)
      yield* fs.writeFile(`${directory}/${month}/${file}`, new TextEncoder().encode('not zstd'))
      const failure = yield* Effect.flip(restoreUsage({ month: '2026-10', directory }))
      assert.strictEqual(failure._tag, 'ColdSegmentInvalid')
      assert.lengthOf(yield* rows, 3)
    }).pipe(Effect.provide([database, NodeServices.layer])),
  )
})
