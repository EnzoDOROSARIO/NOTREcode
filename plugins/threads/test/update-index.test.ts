import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { migrations } from '../src/store.ts'
import { database } from './harness.ts'

describe('the order of threads by last update', () => {
  it.effect('is kept by one index, not by two that every message must move', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'threads', migrations })
      const indexes = yield* sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'threads' AND sql LIKE '%(updated_at DESC%'`
      assert.deepStrictEqual(indexes, [{ name: 'threads_by_update_id' }])
    }).pipe(Effect.provide(database)),
  )
})
