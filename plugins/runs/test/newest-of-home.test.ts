import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Fiber, FileSystem, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { type Journal, makeJournal, migrations } from '../src/journal.ts'
import { platform, scratch } from './fixtures.ts'

const states = ['completed', 'completed', 'completed', 'failed', 'cancelled', 'running', 'waitingApproval']
const kinds = ['claude', 'claude', 'codex', 'background']

/** Few instants for many runs, so that runs of one instant fall on both sides of each limit; some have no thread or no project. */
const runs = Array.from({ length: 84 }, (_, at) => {
  const id = String((at * 37) % 84).padStart(2, '0')
  const state = states[at % states.length] ?? ''
  return {
    run_id: id,
    kind: at === 9 ? 'rare' : (kinds[at % kinds.length] ?? ''),
    state,
    thread_id: at % 9 === 0 ? null : `thread ${at % 5}`,
    project: at % 6 === 0 ? null : `/p${at % 2}`,
    updated_at: 1 + Math.floor(at / 3),
    // Long enough to fill pages of its own, each full of the run's number: that is how `withoutOthers` knows whose page it is.
    input: JSON.stringify(`${id};`.repeat(4_000)),
    snapshot: JSON.stringify({ value: state, context: { runId: id, pendingApproval: null, approvalRequests: 0, reason: null } }),
  }
})

type Filter = Parameters<Journal['listRuns']>[0]

/** What a list has to answer: every run sorted, narrowed, and cut last. */
const expected = (filter: Filter) => {
  const seen = new Map<string, number>()
  return runs
    .toSorted((a, b) => b.updated_at - a.updated_at || (a.run_id < b.run_id ? -1 : 1))
    .filter(
      run =>
        (filter.states?.includes(run.state) ?? true) &&
        (filter.kinds?.includes(run.kind) ?? true) &&
        (filter.kind === undefined || filter.kind === run.kind) &&
        (filter.project === undefined || filter.project === run.project) &&
        (filter.threadId === undefined || filter.threadId === run.thread_id) &&
        (filter.threadIds === undefined || filter.threadIds.some(thread => thread === run.thread_id)) &&
        (filter.runIds === undefined || filter.runIds.includes(run.run_id)),
    )
    .filter(run => {
      if (filter.perThread === undefined) return true
      if (run.thread_id === null) return false
      seen.set(run.thread_id, (seen.get(run.thread_id) ?? 0) + 1)
      return (seen.get(run.thread_id) ?? 0) <= filter.perThread
    })
    .slice(0, filter.limit)
    .map(run => run.run_id)
}

const listed = (db: string, filter: Filter) =>
  Effect.gen(function* () {
    const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })

    return {
      whole: (yield* journal.listRuns(filter)).map(run => run.run_id),
      summaries: (yield* journal.listRunSummaries(filter)).map(run => run.run_id),
    }
  }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: db }))))

const seeded = Effect.gen(function* () {
  const { db } = yield* scratch
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* migrate({ plugin: 'runs', migrations })
    yield* Effect.forEach(
      runs,
      run => sql`INSERT INTO runs ${sql.insert({ ...run, pin_identity: 'pin', pin_plugins: '[]', created_at: 1, last_activity_at: 1 })}`,
    )
    yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`
  }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: db }))))

  return db
})

/**
 * Breaks every run but `kept` in the file: the pages with its input no longer say where the row goes on, so SQLite fails
 * with "malformed" as soon as it reads anything behind the input, as the state, the project and the time are.
 */
const withoutOthers = (bytes: Uint8Array, kept: ReadonlyArray<string>) => {
  const broken = bytes.slice()
  const pageSize = new DataView(bytes.buffer, bytes.byteOffset).getUint16(16)
  const text = new TextDecoder('latin1')
  const damaged = new Set<string>()
  for (let page = 0; page < bytes.length; page += pageSize) {
    const [, id] = /(\d\d);\1;\1;/u.exec(text.decode(bytes.subarray(page + 4, page + 24))) ?? []
    if (id === undefined || kept.includes(id)) continue
    broken.fill(0xff, page, page + 4)
    damaged.add(id)
  }
  assert.strictEqual(damaged.size, runs.length - kept.length)

  return broken
}

// 2026-12-25: the last 25 finished runs of two kinds read all 14,000 finished runs whole, 30 MB, and held the server for 5.7 s.
describe('the newest runs of the home', () => {
  it.live('are the same as from sorting them all, for every mix of state, kind, project and runs per thread', () =>
    Effect.gen(function* () {
      const db = yield* seeded
      yield* Effect.gen(function* () {
        const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })
        for (const byState of [{}, { states: ['failed'] }, { states: ['completed', 'cancelled'] }, { states: ['running', 'failed', 'paused', 'waiting'] }])
          for (const byKind of [{}, { kind: 'rare' }, { kind: 'none' }, { kinds: ['claude', 'codex'] }, { kind: 'claude', kinds: ['claude', 'codex'] }])
            for (const byProject of [{}, { project: '/p1' }])
              for (const byThread of [{}, { perThread: 1 }, { perThread: 3 }])
                for (const limit of [1, 5, 100]) {
                  const filter = { ...byState, ...byKind, ...byProject, ...byThread, limit }
                  for (const found of [yield* journal.listRuns(filter), yield* journal.listRunSummaries(filter)])
                    assert.deepStrictEqual(
                      found.map(run => run.run_id),
                      expected(filter),
                      JSON.stringify(filter),
                    )
                }
      }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: db }))))
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('of named threads or runs are the same too', () =>
    Effect.gen(function* () {
      const db = yield* seeded
      yield* Effect.gen(function* () {
        const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })
        const ids = runs.map(run => run.run_id)
        for (const byName of [
          { threadId: 'thread 1' },
          { threadIds: ['thread 1', 'thread 2', 'thread 2', 'gone'] },
          { threadId: 'thread 1', threadIds: ['thread 2'] },
          { runIds: [...ids.slice(0, 30), ...ids.slice(0, 2)] },
          { runIds: ids, threadId: 'thread 3' },
          { runIds: ids, project: '/p1' },
        ])
          for (const byState of [
            {},
            { states: ['failed'] },
            { states: ['completed', 'cancelled'] },
            { states: ['running', 'failed'] },
            { states: ['running'] },
          ])
            for (const byKind of [{}, { kind: 'none' }, { kinds: ['claude', 'codex'] }, { kind: 'claude', kinds: ['codex'] }])
              for (const byThread of [{}, { perThread: 1 }, { perThread: 3 }])
                for (const limit of [1, 9, 100]) {
                  const filter = { ...byName, ...byState, ...byKind, ...byThread, limit }
                  assert.deepStrictEqual(
                    (yield* journal.listRunSummaries(filter)).map(run => run.run_id),
                    expected(filter),
                    JSON.stringify(filter),
                  )
                }
      }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: db }))))
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('are read a few at a time, so that a long list lets other work in between', () =>
    Effect.gen(function* () {
      const db = yield* seeded
      yield* Effect.gen(function* () {
        const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })
        const others = runs.map(run => run.run_id)
        for (const filter of [
          { threadIds: ['thread 1', 'thread 2', 'thread 3'] },
          { threadIds: ['thread 1', 'thread 2', 'thread 3'], perThread: 9 },
          { states: ['completed'] },
          {},
          { runIds: others },
        ]) {
          let turns = 0
          const other = yield* Effect.forkChild(
            Effect.forever(
              Effect.andThen(
                Effect.yieldNow,
                Effect.sync(() => (turns += 1)),
              ),
              { disableYield: true },
            ),
            { startImmediately: true },
          )
          const listed = yield* journal.listRunSummaries({ ...filter, limit: 100 })
          yield* Fiber.interrupt(other)
          // Eight runs a piece. The other fiber may not be in line yet at the first pause.
          assert.isAbove(listed.length, 24)
          assert.isAtLeast(turns, Math.ceil(listed.length / 8) - 2, JSON.stringify(filter))
        }
      }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: db }))))
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  const filters: ReadonlyArray<Filter> = [
    { states: ['completed', 'cancelled'], kinds: ['claude', 'codex'], limit: 5 },
    { states: ['completed', 'cancelled'], limit: 5 },
    { states: ['completed'], kind: 'none', limit: 5 },
    { kinds: ['claude', 'codex'], limit: 5 },
    { project: '/p1', limit: 5 },
    { project: '/p1', states: ['completed', 'failed'], limit: 5 },
    { project: '/p1', kind: 'codex', states: ['completed'], limit: 5 },
    { states: ['running', 'failed', 'paused', 'waiting'], perThread: 1, limit: 2 },
    { kind: 'claude', perThread: 1, limit: 2 },
    { project: '/p1', perThread: 2, limit: 2 },
    { perThread: 1, limit: 2 },
  ]
  for (const filter of filters)
    it.live(`read no other run whole: ${JSON.stringify(filter)}`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const db = yield* seeded
        const answer = expected(filter)
        // A run of the same instant as the last one is read to order the two by id.
        const last = runs.find(run => run.run_id === answer.at(-1))?.updated_at
        const tied = runs.filter(run => run.updated_at === last).map(run => run.run_id)
        yield* fs.writeFile(db, withoutOthers(yield* fs.readFile(db), [...new Set([...answer, ...tied])]))

        assert.deepStrictEqual(yield* listed(db, filter), { whole: answer, summaries: answer })
      }).pipe(Effect.scoped, Effect.provide(platform)),
    )
})
