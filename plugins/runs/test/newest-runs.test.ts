import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { type Journal, makeJournal, migrations } from '../src/journal.ts'
import { RunLifecycle } from '../src/run-machine.ts'
import { platform, scratch } from './fixtures.ts'

/** A journal in a scratch home, and a second one on the same file, as another process has. */
const withJournals = <A, E>(use: (journal: Journal, other: Journal, sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const { db } = yield* scratch
    return yield* Effect.gen(function* () {
      yield* migrate({ plugin: 'runs', migrations })
      const listeners = { onEvent: Effect.void, onSignal: Effect.void }
      return yield* use(yield* makeJournal(listeners), yield* makeJournal(listeners), yield* SqlClient.SqlClient)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: db })))
  }).pipe(Effect.scoped, Effect.provide(platform))

const startRun = (journal: Journal, runId: string, threadId: string, kind = 'agent.turn') =>
  journal.createRun({ runId, kind, threadId, input: null, snapshot: RunLifecycle.initial(runId).persisted, pin: { identity: 'x', plugins: [] } })

/** Marks a run completed as its last drive does: its state, its snapshot and its time move together. */
const finish = (sql: SqlClient.SqlClient, runId: string, at: number) =>
  sql`UPDATE runs SET state = 'completed', snapshot = json_set(snapshot, '$.value', 'completed'), updated_at = ${at} WHERE run_id = ${runId}`

const newest = (journal: Journal, threadIds: ReadonlyArray<string>, kind?: string) =>
  Effect.map(journal.listRunSummaries({ threadIds, kind, perThread: 1, limit: 100 }), rows => rows.map(row => row.run_id))

/**
 * The thread list's counts ask for the newest run of every thread each time any run changes. Every ask read them all
 * again, which was most of what a count cost (2026-12-24).
 */
describe('the newest run of each thread', () => {
  it.effect('is read once: a later ask reads only the threads whose runs were written since', () =>
    withJournals((journal, _other, sql) =>
      Effect.gen(function* () {
        yield* startRun(journal, 'quiet-1', 'quiet')
        yield* finish(sql, 'quiet-1', 0)
        yield* startRun(journal, 'busy-1', 'busy')
        yield* finish(sql, 'busy-1', 0)
        yield* TestClock.adjust('5 minutes')
        assert.deepStrictEqual(yield* newest(journal, ['quiet', 'busy', 'unused']), ['busy-1', 'quiet-1'])

        // Reading this run again would fail: its snapshot is no JSON any more.
        yield* sql`UPDATE runs SET snapshot = 'unreadable' WHERE run_id = 'quiet-1'`
        yield* TestClock.adjust('5 minutes')
        yield* startRun(journal, 'busy-2', 'busy')
        assert.deepStrictEqual(yield* newest(journal, ['quiet', 'busy', 'unused']), ['busy-2', 'quiet-1'])
      }),
    ),
  )

  it.effect('follows runs another process starts, on a thread that had none too', () =>
    withJournals((journal, other, sql) =>
      Effect.gen(function* () {
        yield* startRun(journal, 'a-1', 'a')
        yield* finish(sql, 'a-1', 0)
        assert.deepStrictEqual(yield* newest(journal, ['a', 'b']), ['a-1'])
        yield* TestClock.adjust('5 minutes')
        yield* startRun(other, 'b-1', 'b')
        yield* TestClock.adjust('1 second')
        yield* startRun(other, 'a-2', 'a')
        assert.deepStrictEqual(yield* newest(journal, ['a', 'b']), ['a-2', 'b-1'])
      }),
    ),
  )

  it.effect('follows a finished run another server changes over its own connection', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const server = Effect.gen(function* () {
        yield* migrate({ plugin: 'runs', migrations })

        return { journal: yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void }), sql: yield* SqlClient.SqlClient }
      })
      // Built apart, so each server has its own database connection, as two processes on one home have.
      const open = Effect.flatMap(Layer.build(Layer.fresh(SqlitePlatform.node({ filename: db }))), context => Effect.provideContext(server, context))
      const here = yield* open
      const there = yield* open
      yield* startRun(there.journal, 'a-1', 'a')
      yield* finish(there.sql, 'a-1', 0)
      yield* startRun(there.journal, 'b-1', 'b')
      yield* finish(there.sql, 'b-1', 0)
      yield* TestClock.adjust('5 minutes')
      const states = Effect.map(here.journal.listRunSummaries({ threadIds: ['a', 'b'], perThread: 1, limit: 10 }), rows =>
        rows.map(row => [row.run_id, row.snapshot.value]),
      )
      assert.deepStrictEqual(yield* states, [
        ['a-1', 'completed'],
        ['b-1', 'completed'],
      ])
      yield* TestClock.adjust('5 minutes')
      yield* there.sql`UPDATE runs SET state = 'failed', snapshot = json_set(snapshot, '$.value', 'failed'), updated_at = 600000 WHERE run_id = 'b-1'`
      assert.deepStrictEqual(yield* states, [
        ['b-1', 'failed'],
        ['a-1', 'completed'],
      ])
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('keeps each kind apart from the newest of any kind', () =>
    withJournals((journal, _other, sql) =>
      Effect.gen(function* () {
        yield* startRun(journal, 'turn-1', 'a')
        yield* finish(sql, 'turn-1', 0)
        assert.deepStrictEqual(yield* newest(journal, ['a'], 'agent.turn'), ['turn-1'])
        assert.deepStrictEqual(yield* newest(journal, ['a']), ['turn-1'])
        yield* TestClock.adjust('5 minutes')
        yield* startRun(journal, 'title-1', 'a', 'title')
        assert.deepStrictEqual(yield* newest(journal, ['a'], 'agent.turn'), ['turn-1'])
        assert.deepStrictEqual(yield* newest(journal, ['a']), ['title-1'])
      }),
    ),
  )

  it.effect('does not take the newest of several kinds for the newest of any kind', () =>
    withJournals((journal, _other, sql) =>
      Effect.gen(function* () {
        yield* startRun(journal, 'turn-1', 'a')
        yield* finish(sql, 'turn-1', 0)
        yield* startRun(journal, 'title-1', 'a', 'title')
        yield* finish(sql, 'title-1', 1)
        yield* TestClock.adjust('5 minutes')
        const ofKinds = Effect.map(journal.listRunSummaries({ threadIds: ['a'], kinds: ['agent.turn', 'other'], perThread: 1, limit: 1 }), rows =>
          rows.map(row => row.run_id),
        )
        assert.deepStrictEqual(yield* ofKinds, ['turn-1'])
        assert.deepStrictEqual(yield* newest(journal, ['a']), ['title-1'])
        assert.deepStrictEqual(yield* ofKinds, ['turn-1'])
      }),
    ),
  )

  it.effect('says how far a run still going is, though its progress does not count as a change of the run', () =>
    withJournals((journal, _other, sql) =>
      Effect.gen(function* () {
        yield* startRun(journal, 'a-1', 'a')
        yield* newest(journal, ['a'])
        yield* TestClock.adjust('5 minutes')
        yield* newest(journal, ['a'])
        yield* sql`UPDATE runs SET last_activity_at = 299000 WHERE run_id = 'a-1'`
        const rows = yield* journal.listRunSummaries({ threadIds: ['a'], perThread: 1, limit: 1 })
        assert.deepStrictEqual(
          rows.map(row => row.last_activity_at),
          [299_000],
        )
      }),
    ),
  )

  it.effect('falls back to the run before when the newest one is deleted by another process', () =>
    withJournals((journal, other, sql) =>
      Effect.gen(function* () {
        yield* startRun(journal, 'a-1', 'a')
        yield* finish(sql, 'a-1', 0)
        yield* startRun(journal, 'a-2', 'a')
        yield* finish(sql, 'a-2', 1)
        assert.deepStrictEqual(yield* newest(journal, ['a']), ['a-2'])
        yield* TestClock.adjust('5 minutes')
        yield* newest(journal, ['a'])
        yield* TestClock.adjust('5 minutes')
        yield* other.deleteRun('a-2')
        assert.deepStrictEqual(yield* newest(journal, ['a']), ['a-1'])
        yield* other.deleteRun('a-1')
        assert.deepStrictEqual(yield* newest(journal, ['a']), [])
      }),
    ),
  )
})
