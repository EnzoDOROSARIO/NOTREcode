import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, FileSystem, Layer, Option, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import type { ProvisionReceipt } from '../src/provision-contracts.ts'
import { makeProvisionStore, provisionMigrations } from '../src/provision-store.ts'

/**
 * `accounts.provision.list` reads the stored state; only `fresh` writes `expired`, and a read never writes. So the list
 * decides a receipt's effective state against the current clock: an approved receipt past its lifetime is expired for
 * the person reading it, while the row keeps its approval and a read still never moves it.
 */

const base: ProvisionReceipt = {
  receipt: 'prv_aaaaaaaaaaaaaaaa',
  account: 'api-1',
  provider: 'mistral',
  credentialKind: 'api-key',
  transfer: 'copy',
  target: { kind: 'device', deviceId: 'dev-1' },
  targetLabel: 'laptop',
  destination: { kind: 'cli-login' },
  state: 'approved',
  digest: 'a'.repeat(64),
  note: 'the key is pasted once',
  createdAt: 1,
  expiresAt: 100,
  approvedAt: 10,
  approvedBy: 'owner',
  sentAt: null,
  receivedAt: null,
  revokedAt: null,
  revokedReason: null,
}

const receipt = (overrides: Partial<ProvisionReceipt>): ProvisionReceipt => ({ ...base, ...overrides })

/** A real SQLite file holding only the receipts table, and the store over it. */
const provisionStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-provision-list-' })
  const services = yield* Layer.build(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: path.join(root, 'db.sqlite') })))
  for (const migration of provisionMigrations) yield* migration.run.pipe(Effect.provideContext(services))

  return makeProvisionStore(Context.get(services, SqlClient.SqlClient))
}).pipe(Effect.provide(NodeServices.layer))

describe('accounts.provision.list', () => {
  it.effect('at its expiry instant an approved receipt lists as expired, keeps its approval, and cannot hide a valid one under limit 1', () =>
    Effect.gen(function* () {
      const store = yield* provisionStore
      // A expires at 100, B at 1000, C already at 50; D arrived and never ages out.
      yield* store.insert(receipt({ receipt: 'prv_aaaaaaaaaaaaaaaa', createdAt: 1, expiresAt: 100 }))
      yield* store.insert(receipt({ receipt: 'prv_bbbbbbbbbbbbbbbb', createdAt: 2, expiresAt: 1_000, approvedBy: null, approvedAt: null }))
      yield* store.insert(receipt({ receipt: 'prv_cccccccccccccccc', createdAt: 3, expiresAt: 50 }))
      yield* store.insert(
        receipt({ receipt: 'prv_dddddddddddddddd', createdAt: 4, expiresAt: 50, state: 'received', receivedAt: 20, approvedBy: null, approvedAt: null }),
      )

      const approved = yield* store.list({ state: 'approved', limit: 10, now: 100 })
      assert.deepStrictEqual(
        approved.map(each => each.receipt),
        ['prv_bbbbbbbbbbbbbbbb'],
      )

      const expired = yield* store.list({ state: 'expired', limit: 10, now: 100 })
      assert.deepStrictEqual(
        expired.map(each => each.receipt),
        ['prv_cccccccccccccccc', 'prv_aaaaaaaaaaaaaaaa'],
      )
      assert.strictEqual(expired[1]?.approvedBy, 'owner')

      // The limit applies to the filtered rows: an expired receipt cannot push a valid one past the edge.
      const one = yield* store.list({ state: 'approved', limit: 1, now: 100 })
      assert.deepStrictEqual(
        one.map(each => each.receipt),
        ['prv_bbbbbbbbbbbbbbbb'],
      )

      const received = yield* store.list({ state: 'received', limit: 10, now: 100 })
      assert.deepStrictEqual(
        received.map(each => each.receipt),
        ['prv_dddddddddddddddd'],
      )

      // A read never writes: the row still holds the approval it was saved with.
      const stored = yield* store.get('prv_aaaaaaaaaaaaaaaa')
      assert.strictEqual(Option.getOrThrow(stored).state, 'approved')
    }),
  )

  it.effect('a received or revoked receipt never ages out, and the limit is taken after the filter', () =>
    Effect.gen(function* () {
      const store = yield* provisionStore
      yield* store.insert(receipt({ receipt: 'prv_aaaaaaaaaaaaaaaa', createdAt: 1, expiresAt: 100 }))
      yield* store.insert(
        receipt({ receipt: 'prv_eeeeeeeeeeeeeeee', createdAt: 3, expiresAt: 5, state: 'revoked', revokedAt: 6, revokedReason: 'owner withdrew it' }),
      )
      yield* store.insert(
        receipt({ receipt: 'prv_ffffffffffffffff', createdAt: 2, expiresAt: 5, state: 'received', receivedAt: 6, approvedBy: null, approvedAt: null }),
      )
      yield* store.insert(receipt({ receipt: 'prv_gggggggggggggggg', createdAt: 4, expiresAt: 1_000, approvedBy: null, approvedAt: null }))

      // Long after their lifetime, the two states that delivered or were withdrawn keep what they are.
      const received = yield* store.list({ state: 'received', limit: 10, now: 100_000 })
      assert.deepStrictEqual(
        received.map(each => each.state),
        ['received'],
      )
      const revoked = yield* store.list({ state: 'revoked', limit: 10, now: 100_000 })
      assert.deepStrictEqual(
        revoked.map(each => each.state),
        ['revoked'],
      )

      // The newest two rows, whatever their state, with the aged one shown as expired.
      const newest = yield* store.list({ limit: 2, now: 100 })
      assert.deepStrictEqual(
        newest.map(each => [each.receipt, each.state]),
        [
          ['prv_gggggggggggggggg', 'approved'],
          ['prv_eeeeeeeeeeeeeeee', 'revoked'],
        ],
      )

      // The limit is taken after the filter: newer rows a state excludes do not consume it.
      const oldest = yield* store.list({ state: 'expired', limit: 1, now: 100 })
      assert.deepStrictEqual(
        oldest.map(each => [each.receipt, each.state]),
        [['prv_aaaaaaaaaaaaaaaa', 'expired']],
      )
    }),
  )
})
