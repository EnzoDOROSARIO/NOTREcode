import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { readColdSegment } from '@notrecode/storage/cold-segments'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Clock, Duration, Effect, Exit, FileSystem, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { activity, awaitApproval, runKind, StepRecords } from '../src/authoring.ts'
import { runsApprove, runsDiffRecords, runsFork, runsGet, runsPrune, runsRecord, runsReplay, runsStart, runsStoreLists } from '../src/index.ts'
import { makeJournal, migrations } from '../src/journal.ts'
import { keepLists, splitRecord } from '../src/shared-values.ts'
import type { ListForm } from '../src/storage-contracts.ts'
import { platform, restart } from './fixtures.ts'

const quiet = { storageWarning: false, timerPollInterval: '1 day' } as const

const home = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-shared-values-' })

  return { db: path.join(root, 'notrecode.sqlite'), file: path.join(root, 'out.txt'), archive: path.join(root, 'archive', 'runs') }
})

const query = <S extends Schema.Top>(db: string, schema: S, statement: string) =>
  Effect.flatMap(SqlClient.SqlClient, sql => Effect.flatMap(sql.unsafe(statement), Schema.decodeUnknownEffect(Schema.Array(schema)))).pipe(
    Effect.provide(SqlitePlatform.node({ filename: db })),
  )

const Count = Schema.Struct({ n: Schema.Number })
const Segment = Schema.Struct({ file: Schema.String, rows: Schema.Number, sha256: Schema.String })
const Line = Schema.fromJsonString(Schema.Struct({ table: Schema.String, row: Schema.Record(Schema.String, Schema.Json) }))

/** A plugin list long enough to be shared. */
const plugins = Array.from({ length: 40 }, (_, index) => ({ id: `plugin-${index}`, version: '1.0.0', hash: `${index}`.padStart(16, '0') }))
const tools = { fingerprint: 'f', byName: Object.fromEntries(plugins.map(plugin => [`tool "${plugin.id}" é`, plugin.hash])) }

/** Enough loaded plugins for their list to be worth sharing. */
const extra = plugins.slice(0, 15).map(plugin => definePlugin({ id: plugin.id, version: plugin.version, setup: Effect.succeed([]) }))

const pin = JSON.stringify(plugins.map(plugin => `${plugin.id}@${plugin.version}`))
const stepData = { through: 1.5, tools, params: { note: 'é "quoted" \n' } }
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

/** `count` ended runs as an earlier version wrote them, each with its own copy of the lists. */
const seed = (count: number, name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
      INSERT INTO runs (run_id, kind, input, snapshot, state, pin_identity, pin_plugins, created_at, updated_at)
      SELECT ${name} || '-' || i, 'k', '{}', '{}', 'completed', 'pin-1', ${pin}, i, i FROM n`
    for (const [record, at, data] of [
      ['run:start', 1, { plugins }],
      ['step', 2, stepData],
    ] as const)
      yield* sql`INSERT INTO run_records (run_id, name, at, data) SELECT run_id, ${record}, ${at}, ${JSON.stringify(data)} FROM runs WHERE kind = 'k'`
  })

/** A clock that stands still while work runs and jumps ahead instead of sleeping, so a budget of 1 ms is one step. */
const withClock = (onSleep: () => Effect.Effect<void>) => {
  let now = 0
  return Effect.provideService(Clock.Clock, {
    currentTimeMillisUnsafe: () => now,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
    sleep: duration =>
      Effect.andThen(
        onSleep(),
        Effect.sync(() => void (now += Duration.toMillis(duration))),
      ),
  })
}
const oneStep = (form: ListForm) => Effect.suspend(() => keepLists(form, { pause: '1 second', budget: '1 millis' }).pipe(withClock(() => Effect.void)))
const toTheEnd = (form: ListForm) => Effect.suspend(() => keepLists(form, { pause: '1 second' }).pipe(withClock(() => Effect.void)))

/** Over a connection of its own, as another process would. */
const onDatabase = <A, E>(db: string, work: Effect.Effect<A, E, SqlClient.SqlClient>) => Effect.provide(work, SqlitePlatform.node({ filename: db }))

/** The rows that name a shared list. */
const moved = (db: string) =>
  Effect.gen(function* () {
    const [records] = yield* query(db, Count, 'SELECT COUNT(*) AS n FROM run_records WHERE shared_id IS NOT NULL')
    const [runs] = yield* query(db, Count, "SELECT COUNT(*) AS n FROM runs WHERE pin_plugins = '[]'")

    return { records: records?.n, runs: runs?.n ?? 0 }
  })

/** Run kind `fixture.ask`: a step that records the tools it was given, then an approval when `ask`, then another step. */
const askPlugin = (version: string) =>
  definePlugin({
    id: 'fixture-ask',
    version,
    setup: Effect.succeed(
      runKind({
        kind: 'fixture.ask',
        description: 'Two steps, with an approval between them when asked.',
        input: Schema.Struct({ ask: Schema.Boolean }),
        output: Schema.Struct({ total: Schema.Number }),
        run: input =>
          Effect.gen(function* () {
            const output = Schema.Struct({ n: Schema.Number })
            const first = yield* activity('first', Effect.as(StepRecords.record('first', { tools, model: 'scripted/default' }), { n: 1 }), { output })
            if (input.ask) yield* awaitApproval('ship?')
            const second = yield* activity('second', Effect.succeed({ n: 2 }), { output })

            return { total: first.n + second.n }
          }),
      }),
    ),
  })

describe('values runs share', () => {
  it('takes only a long plugin or tool list out of a record', () => {
    assert.deepStrictEqual(splitRecord({ plugins }), { data: {}, shared: { field: 'plugins', value: JSON.stringify(plugins) } })
    assert.deepStrictEqual(splitRecord({ tools, params: 1 }), { data: { params: 1 }, shared: { field: 'tools', value: JSON.stringify(tools) } })
    for (const data of [{ plugins: [] }, { calls: plugins }, { tools: 'x'.repeat(2_000) }, plugins, null, 'text'])
      assert.deepStrictEqual(splitRecord(data), { data, shared: null })
  })

  it.effect('runs on the same plugins store their list once, and each still answers it, forked and archived too', () =>
    Effect.gen(function* () {
      const scratch = yield* home
      const shared = { ...quiet, shareLists: true }
      const read = yield* restart({
        db: scratch.db,
        runs: shared,
        plugins: extra,
        use: ({ kernel }) =>
          Effect.gen(function* () {
            yield* kernel.invoke(runsStoreLists, { apply: true })
            for (const runId of ['a', 'b']) yield* kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: scratch.file, lines: ['x'] }, runId })
            const fork = yield* kernel.invoke(runsFork, { runId: 'a', through: 1 })
            const a = yield* kernel.invoke(runsRecord, { runId: 'a' })

            return { a, b: yield* kernel.invoke(runsRecord, { runId: 'b' }), fork: yield* kernel.invoke(runsRecord, { runId: fork.run.runId }) }
          }),
      })
      assert.isAbove(read.a.pin.plugins.length, 0)
      for (const other of [read.b, read.fork]) assert.deepStrictEqual([other.pin, other.plugins], [read.a.pin, read.a.plugins])
      assert.deepStrictEqual(yield* query(scratch.db, Count, 'SELECT COUNT(*) AS n FROM run_pins'), [{ n: 1 }])
      assert.deepStrictEqual(yield* query(scratch.db, Count, 'SELECT COUNT(*) AS n FROM run_shared_values'), [{ n: 1 }])
      assert.deepStrictEqual(yield* query(scratch.db, Count, "SELECT COUNT(*) AS n FROM runs WHERE pin_plugins != '[]'"), [{ n: 0 }])

      yield* restart({
        db: scratch.db,
        runs: shared,
        plugins: extra,
        use: ({ kernel }) =>
          Effect.gen(function* () {
            assert.strictEqual((yield* kernel.invoke(runsGet, { runId: 'a' })).state, 'completed')
            yield* TestClock.adjust('31 days')
            yield* kernel.invoke(runsPrune, { olderThanDays: 30, confirm: true })
          }),
      })
      const path = yield* Path.Path
      const [segment] = yield* query(scratch.db, Segment, 'SELECT file, rows, sha256 FROM run_archive_segments')
      assert.isDefined(segment)
      const lines = yield* readColdSegment({ ...segment, file: path.join(scratch.archive, segment.file) })
      const rows = lines.map(line => Schema.decodeUnknownSync(Line)(line))
      const archived = rows.find(line => line.table === 'runs' && line.row['run_id'] === 'a')
      assert.strictEqual(archived?.row['pin_plugins'], JSON.stringify(read.a.pin.plugins), 'a segment holds the list itself')
      const start = rows.find(line => line.table === 'run_records' && line.row['run_id'] === 'a' && line.row['name'] === 'run:start')
      assert.deepStrictEqual(start?.row, { run_id: 'a', name: 'run:start', at: 0, data: JSON.stringify({ plugins: read.a.plugins }) })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('a run driven, forked, compared or replayed answers the same before, halfway and after, in both directions', () =>
    Effect.gen(function* () {
      const { db } = yield* home
      const life = <A, E, R>(version: string, use: (kernel: KernelShape) => Effect.Effect<A, E, R>) =>
        restart({ db, runs: quiet, plugins: [...extra, askPlugin(version)], use: ({ kernel }) => use(kernel) })
      const start = (kernel: KernelShape, runId: string) => kernel.invoke(runsStart, { kind: 'fixture.ask', input: { ask: runId.startsWith('waits') }, runId })

      yield* life('1.0.0', kernel =>
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* kernel.invoke(runsStoreLists, { apply: true }), {
            form: 'perRun',
            finished: true,
            rewritten: 0,
            recordsLeft: 0,
            runsLeft: 0,
          })
          yield* start(kernel, 'first')
        }),
      )
      // Between the two runs compared: a step that changes 32 rows leaves the second as it was.
      yield* onDatabase(db, seed(100, 'filler'))
      yield* life('2.0.0', kernel =>
        Effect.forEach(['second', 'waits-0', 'waits-1', 'waits-2', 'waits-3', 'waits-4'], runId => start(kernel, runId), { discard: true }),
      )
      assert.deepStrictEqual(yield* moved(db), { records: 0, runs: 0 }, 'every row starts in the earlier form')

      const answers = (stage: number) =>
        life('2.0.0', kernel =>
          Effect.gen(function* () {
            const waiting = `waits-${stage}`
            assert.strictEqual((yield* kernel.invoke(runsGet, { runId: waiting })).state, 'waitingApproval')
            yield* kernel.invoke(runsApprove, { runId: waiting })
            const driven = yield* kernel.invoke(runsRecord, { runId: waiting })
            const { run } = yield* kernel.invoke(runsFork, { runId: 'first', through: 1 })
            const forked = yield* kernel.invoke(runsRecord, { runId: run.runId })

            return {
              first: yield* kernel.invoke(runsRecord, { runId: 'first' }),
              second: yield* kernel.invoke(runsRecord, { runId: 'second' }),
              compared: yield* kernel.invoke(runsDiffRecords, { a: 'first', b: 'second' }),
              replayed: yield* kernel.invoke(runsReplay, { runId: 'second' }),
              replayedOnOthers: yield* kernel.invoke(runsReplay, { runId: 'first' }),
              driven: { state: (yield* kernel.invoke(runsGet, { runId: waiting })).state, pin: driven.pin, plugins: driven.plugins },
              forked: { pin: forked.pin, plugins: forked.plugins },
            }
          }),
        )

      const before = yield* answers(0)
      assert.strictEqual(before.driven.state, 'completed')
      assert.strictEqual(before.replayed.outcome, 'identical')
      assert.isNotNull(before.replayedOnOthers.planDrift, 'the first run was made on another version')
      assert.notDeepEqual(before.first.plugins, before.second.plugins)

      yield* onDatabase(db, oneStep('once'))
      assert.deepStrictEqual(yield* moved(db), { records: 32, runs: 0 })
      assert.deepStrictEqual(yield* answers(1), before, 'halfway')
      yield* onDatabase(db, toTheEnd('once'))
      assert.isAbove((yield* moved(db)).runs, 100)
      assert.deepStrictEqual(yield* answers(2), before, 'after')

      yield* onDatabase(db, oneStep('perRun'))
      assert.deepStrictEqual(yield* answers(3), before, 'halfway back')
      yield* onDatabase(db, toTheEnd('perRun'))
      assert.deepStrictEqual(yield* moved(db), { records: 0, runs: 0 })
      assert.deepStrictEqual(yield* answers(4), before, 'back')
      assert.deepStrictEqual(yield* moved(db), { records: 0, runs: 0 }, 'a new run keeps its own lists too')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('an update moves nothing at its start; a walk killed halfway goes on, and the way back gives each row its own list again', () =>
    Effect.gen(function* () {
      const { db } = yield* home
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const at = migrations.findIndex(migration => migration.id === '031-run-shared-values')
        yield* migrate({ plugin: 'runs', migrations: migrations.slice(0, at) })
        yield* seed(400, 'run')
        yield* sql`UPDATE runs SET state = 'waiting' WHERE run_id = 'run-400'`
        yield* sql`INSERT INTO run_records (run_id, name, at, data) VALUES ('run-1', 'small', 3, '{"tools":{"byName":{}}}')`
        const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })
        const same = (when: string) =>
          Effect.forEach(['run-1', 'run-200', 'run-400'], runId =>
            Effect.map(journal.records(runId), records =>
              assert.deepStrictEqual(
                records,
                [
                  { name: 'run:start', at: 1, data: { plugins } },
                  { name: 'step', at: 2, data: stepData },
                  ...(runId === 'run-1' ? [{ name: 'small', at: 3, data: { tools: { byName: {} } } }] : []),
                ],
                `${runId} ${when}`,
              ),
            ),
          )
        const shared = sql`SELECT COUNT(*) AS n FROM run_records WHERE shared_id IS NOT NULL`

        yield* migrate({ plugin: 'runs', migrations })
        assert.deepStrictEqual(yield* shared, [{ n: 0 }], 'the start moved nothing')
        yield* same('before')

        // Dies in the first pause: the step before it is committed.
        assert.isTrue(Exit.isFailure(yield* Effect.exit(keepLists('once', { pause: '1 second' }).pipe(withClock(() => Effect.die('killed'))))))
        assert.deepStrictEqual(yield* shared, [{ n: 32 }])
        yield* same('halfway')

        yield* toTheEnd('once')
        assert.deepStrictEqual(yield* shared, [{ n: 800 }])
        assert.deepStrictEqual(yield* sql`SELECT COUNT(*) AS n FROM run_shared_values`, [{ n: 2 }])
        assert.deepStrictEqual(yield* sql`SELECT run_id FROM runs WHERE pin_plugins != '[]'`, [{ run_id: 'run-400' }], 'a run not ended keeps its own list')
        assert.deepStrictEqual(yield* sql`SELECT plugins FROM run_pins`, [{ plugins: pin }])
        yield* same('after')
        // 801 records of under 100 bytes: an UPDATE alone leaves each on the page its long list needed.
        const [held] = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM dbstat WHERE name = 'run_records'`
        assert.isBelow(held?.n ?? Infinity, 60, 'the pages the lists filled are free again')

        yield* toTheEnd('perRun')
        // What an earlier version reads: the row's own columns.
        const rows = yield* sql<{ data: string }>`SELECT data FROM run_records WHERE run_id = 'run-200' ORDER BY at`
        assert.deepStrictEqual(
          rows.map(row => decodeJson(row.data)),
          [{ plugins }, stepData],
        )
        assert.deepStrictEqual(yield* shared, [{ n: 0 }])
        assert.deepStrictEqual(yield* sql`SELECT COUNT(*) AS n FROM runs WHERE pin_plugins = ${pin}`, [{ n: 400 }])
        assert.strictEqual(yield* toTheEnd('perRun'), 0, 'the daily pass leaves the form asked for alone')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename: db })))
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('a server moves nothing while the setting is off; on, it converts once no earlier server can answer; off again, it writes all back', () =>
    Effect.gen(function* () {
      const { db } = yield* home
      yield* onDatabase(db, Effect.andThen(migrate({ plugin: 'runs', migrations }), seed(20, 'run')))
      // Each server starts one run of its own, whose list is long enough to be shared.
      const server = <A, E, R>(shareLists: boolean | undefined, runId: string, use: Effect.Effect<A, E, R>) =>
        restart({
          db,
          runs: { ...quiet, ...(shareLists === undefined ? {} : { shareLists }) },
          plugins: [...extra, askPlugin('1.0.0')],
          use: ({ kernel }) => Effect.andThen(kernel.invoke(runsStart, { kind: 'fixture.ask', input: { ask: false }, runId }), use),
        })
      // The steps are real writes with test-clock pauses between them: each look moves the clock past one.
      const until = (done: (now: { readonly records: number | undefined; readonly runs: number }) => boolean) =>
        Effect.gen(function* () {
          for (let look = 0; look < 200 && !done(yield* moved(db)); look++) yield* TestClock.adjust('1 second')
          return yield* moved(db)
        })

      yield* server(
        undefined,
        'off',
        Effect.gen(function* () {
          yield* TestClock.adjust('3 days')
          assert.deepStrictEqual(yield* moved(db), { records: 0, runs: 0 }, 'off by default: an earlier build reads every run')
        }),
      )
      // The wait counts from the update that brought the new form: as if it came just now, not three days ago.
      const now = yield* Clock.currentTimeMillis
      yield* onDatabase(
        db,
        Effect.flatMap(
          Effect.service(SqlClient.SqlClient),
          sql => sql`UPDATE _migrations SET applied_at = ${now} WHERE plugin = 'runs' AND id = '031-run-shared-values'`,
        ),
      )
      yield* server(
        true,
        'on',
        Effect.gen(function* () {
          yield* TestClock.adjust('15 minutes')
          assert.deepStrictEqual(yield* moved(db), { records: 0, runs: 0 })
          yield* TestClock.adjust('1 minute')
          const { runs } = yield* until(now => now.runs === 22)
          assert.strictEqual(runs, 22)
        }),
      )
      yield* server(
        false,
        'off-again',
        Effect.gen(function* () {
          yield* TestClock.adjust('16 minutes')
          assert.deepStrictEqual(yield* until(now => now.runs === 0 && now.records === 0), { records: 0, runs: 0 })
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
