import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { relayCryptoLayer } from '../src/channel.ts'
import { makeDeviceStore, migrations } from '../src/store.ts'

const database = SqlitePlatform.node({ filename: ':memory:' })

/** How many joiners one door parks before it stops answering, for a given `waiting` setting. */
const parked = (waiting: number) =>
  Effect.gen(function* () {
    yield* migrate({ plugin: 'relay', migrations })
    const store = makeDeviceStore(yield* SqlClient.SqlClient, { waiting })
    const door = yield* store.createDoor({ expose: ['@default'], ttlMs: 600_000, approve: false })
    let count = 0
    for (let index = 0; index < 40; index++) {
      const request = yield* store.createRequest({ door: door.id, did: `did:key:joiner${index}`, name: `phone ${index}`, sas: '0000-0000' })
      if (request === undefined) break
      count++
    }

    return count
  }).pipe(Effect.provide(database), Effect.provide(relayCryptoLayer))

describe('the joiners one door parks', () => {
  it.effect('stay under the ceiling whatever the waiting setting says', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* parked(1_000), 16, 'a large setting is held at the ceiling')
      assert.strictEqual(yield* parked(Number.POSITIVE_INFINITY), 5, 'a setting that is no number keeps the default')
      assert.strictEqual(yield* parked(Number.NaN), 5, 'a setting that is no number keeps the default')
      assert.strictEqual(yield* parked(0), 1, 'a door parks at least one joiner')
      assert.strictEqual(yield* parked(3.7), 3, 'a fraction is cut to whole joiners')
    }),
  )
})
