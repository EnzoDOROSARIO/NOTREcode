import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { accountsAdd, accountsList, accountsMergeHomes, accountsSelect } from '../src/contracts.ts'
import { makeMaintenanceStore, maintenanceMigrations } from '../src/maintenance-store.ts'
import { makeProvisionStore, provisionMigrations } from '../src/provision-store.ts'
import { accountsKernel } from './harness.ts'

/**
 * `it.effect` holds the clock still, so all accounts of a test carry the same millisecond, as accounts one import adds
 * can. Only the order they were written in may decide then, never their ids.
 */

/** Ids whose alphabetical order is neither the written order nor its reverse. */
const ids = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']

const addAll = Effect.gen(function* () {
  const { kernel, database } = yield* accountsKernel()
  yield* Effect.forEach(ids, id => kernel.invoke(accountsAdd, { id, kind: 'claude' }))

  return { kernel, database }
})

const memory = Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)

describe('accounts written in the same millisecond', () => {
  it.effect('accounts.list answers the first added first', () =>
    Effect.gen(function* () {
      const { kernel } = yield* addAll
      const listed = yield* kernel.invoke(accountsList, {})
      assert.deepStrictEqual(
        listed.map(each => each.account.id),
        ids,
      )
    }),
  )

  it.effect('accounts.select prefers the first added among accounts of one priority', () =>
    Effect.gen(function* () {
      const { kernel } = yield* addAll
      const selection = yield* kernel.invoke(accountsSelect, { kind: 'claude' })
      assert.deepStrictEqual([selection.account.id, ...selection.alternatives], ids)
    }),
  )

  it.effect('accounts.mergeHomes keeps the account that was there first', () =>
    Effect.gen(function* () {
      const { kernel, database } = yield* addAll
      const services = yield* Layer.build(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: database })))
      const sql = Context.get(services, SqlClient.SqlClient)
      yield* sql`UPDATE ai_accounts SET profile_dir = '/one/home', profile_owned = 0`
      const { groups } = yield* kernel.invoke(accountsMergeHomes, {})
      assert.deepStrictEqual(
        groups.map(group => [group.kept, ...group.folded]),
        [ids],
      )
    }),
  )
})

describe('receipts and grants written in the same millisecond', () => {
  it.effect('provisioning receipts are listed the last written first', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'ai-accounts', migrations: provisionMigrations })
      const store = makeProvisionStore(yield* SqlClient.SqlClient)
      const receipts = ids.map(id => `prv_${id.charAt(0).repeat(16)}`)
      yield* Effect.forEach(receipts, receipt =>
        store.insert({
          receipt,
          account: 'api-1',
          provider: 'mistral',
          credentialKind: 'api-key',
          transfer: 'copy',
          target: { kind: 'device', deviceId: 'dev-1' },
          targetLabel: 'laptop',
          destination: { kind: 'cli-login' },
          state: 'proposed',
          digest: 'a'.repeat(64),
          note: '',
          createdAt: 1_000,
          expiresAt: 9_000,
          approvedAt: null,
          approvedBy: null,
          sentAt: null,
          receivedAt: null,
          revokedAt: null,
          revokedReason: null,
        }),
      )

      const listed = yield* store.list({ limit: 10, now: 2_000 })
      assert.deepStrictEqual(
        listed.map(each => each.receipt),
        receipts.toReversed(),
      )
    }).pipe(Effect.provide(memory)),
  )

  it.effect('update grants and update receipts are listed the last written first', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'ai-accounts', migrations: maintenanceMigrations })
      const store = makeMaintenanceStore(yield* SqlClient.SqlClient)
      const machine = { machineId: 'm1', recipient: 'alice', providers: null, note: '' }
      yield* Effect.forEach(ids, grantId => store.putGrant({ ...machine, grantId, issuedAt: 1_000, expiresAt: 9_000, revokedAt: null }))
      const batch = { batchId: 'b1', planId: 'p1', machineId: 'm1', state: 'updated' as const, startedAt: 1_000, finishedAt: 1_000, outcomes: [] }
      yield* Effect.forEach(ids, receiptId => store.recordReceipt({ ...batch, receiptId, peerId: receiptId }))

      const grants = yield* store.listGrants()
      const receipts = yield* store.listReceipts(10)
      assert.deepStrictEqual(
        { grants: grants.map(each => each.grantId), receipts: receipts.map(each => each.receiptId) },
        { grants: ids.toReversed(), receipts: ids.toReversed() },
      )
    }).pipe(Effect.provide(memory)),
  )
})
