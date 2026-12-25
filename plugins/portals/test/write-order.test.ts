import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { makePortalsStore, migrations } from '../src/store.ts'

/** Ids whose alphabetical order is neither the written order nor its reverse. */
const ids = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']

describe('portals opened in the same millisecond', () => {
  it.effect('are listed the last opened first', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'portals', migrations })
      const store = makePortalsStore(yield* SqlClient.SqlClient)
      const portal = { thread: 't1', owner: 'alice', port: 5_173, process: null, title: 'app', publicUrl: null, createdAt: 1_000, expiresAt: 9_000 }
      yield* Effect.forEach(ids, id => store.insert({ ...portal, id, closedAt: null }))

      const listed = yield* store.list({ thread: 't1', now: 2_000 })
      assert.deepStrictEqual(
        listed.map(each => each.id),
        ids.toReversed(),
      )
    }).pipe(Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer))),
  )
})
