import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeJournal, migrations } from '../src/journal.ts'
import { platform, scratch } from './fixtures.ts'

/** The runs of a temporary thread end to end are proven beside the threads: `plugins/threads/test/hidden-runs.test.ts`. */
describe('hidden runs in the journal', () => {
  it.live('listRunSummaries filters hidden runs in SQL so newer hidden runs still leave a full page of visible ones', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* migrate({ plugin: 'runs', migrations })
        const insert = (runId: string, hidden: number, updatedAt: number) => {
          const state = 'completed'
          return sql`INSERT INTO runs ${sql.insert({
            run_id: runId,
            kind: 'fixture.hidden',
            state,
            thread_id: null,
            project: null,
            updated_at: updatedAt,
            created_at: 1,
            last_activity_at: 1,
            input: '{}',
            snapshot: JSON.stringify({ value: state, context: { runId, pendingApproval: null, approvalRequests: 0, reason: null } }),
            pin_identity: 'pin',
            pin_plugins: '[]',
            hidden,
          })}`
        }
        yield* insert('visible-1', 0, 1)
        yield* insert('visible-2', 0, 2)
        yield* insert('hidden-1', 1, 3)
        yield* insert('hidden-2', 1, 4)
        yield* insert('hidden-3', 1, 5)
      }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: db }))))

      const listed = yield* Effect.gen(function* () {
        const journal = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void })
        return yield* journal.listRunSummaries({ limit: 2, withoutHidden: true })
      }).pipe(Effect.provide(Layer.fresh(SqlitePlatform.node({ filename: db }))))
      assert.deepStrictEqual(
        listed.map(run => run.run_id),
        ['visible-2', 'visible-1'],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
