import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { makeStore } from '../src/store.ts'

/** Ids whose alphabetical order is neither the written order nor its reverse. */
const ids = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']

describe('machines requested in the same millisecond', () => {
  it.effect('are listed the last requested first', () =>
    Effect.gen(function* () {
      const store = yield* makeStore
      yield* Effect.forEach(ids, id => store.insert({ id, provider: 'local', spec: {}, at: 1_000, idleTtlMs: 60_000, costMicrosPerHour: 0 }))
      // A machine that moves on keeps its place: the list is by when it was requested.
      yield* store.setRun('apple', 'run-1')

      const listed = yield* store.list({}, 2_000)
      assert.deepStrictEqual(
        listed.map(stored => stored.machine.id),
        ids.toReversed(),
      )
    }).pipe(Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer))),
  )
})
