import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { poolsCreate, poolsJoin, poolsLease, poolsLedger, poolsOffer, poolsRank, poolsRelease, poolsUse } from '../src/contracts.ts'
import { as, ask, human, localInstallation } from './harness.ts'

const alice = human('alice')
const bob = human('bob')
const carol = human('carol')
const scriptedCapacity = { _tag: 'Model' as const, provider: 'scripted', model: 'scripted/*', billing: 'api' as const }
const modelNeed = { _tag: 'Model' as const, model: 'scripted/default' }

/** One candidate as `pools.lease` builds it: the offer, and how much of its concurrency is held. */
const candidate = (input: { readonly id: string; readonly owner: string; readonly price: number; readonly active: number }) => ({
  offer: {
    id: input.id,
    pool: 'team',
    owner: input.owner,
    installation: 'x',
    capacity: scriptedCapacity,
    concurrency: 2,
    price: input.price,
    active: input.active,
    state: 'open' as const,
    warning: null,
    offeredAt: 0,
  },
  load: input.active / 2,
})

describe('fair-share allocation', () => {
  it.effect('fair-share lends from the member who has given least, then breaks ties on load, price and id', () =>
    Effect.gen(function* () {
      const kernel = yield* localInstallation()
      const candidates = [
        candidate({ id: 'a', owner: 'alice', price: 2, active: 0 }),
        candidate({ id: 'b', owner: 'bob', price: 1, active: 1 }),
        candidate({ id: 'c', owner: 'dave', price: 3, active: 0 }),
      ]
      const rank = (given: Record<string, number>) => kernel.invoke(poolsRank, { policy: 'fair-share', holder: 'carol', candidates, given })
      assert.deepStrictEqual(yield* rank({ alice: 50, bob: 0, dave: 10 }), ['b', 'c', 'a'], 'bob gave nothing, dave a little, alice most')
      assert.deepStrictEqual(yield* rank({ alice: 5, bob: 5, dave: 5 }), ['a', 'c', 'b'], 'equal given: least loaded, then cheaper, then id')
      assert.deepStrictEqual(yield* rank({}), ['a', 'c', 'b'], 'a member nobody has heard of has given nothing')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a fair-share pool lends the next lease to the member who gave least where cheapest keeps taking the cheaper offer', () =>
    Effect.gen(function* () {
      const kernel = yield* localInstallation()
      /** Two members offer the same capacity, alice's cheaper; carol takes, uses and releases twice. */
      const secondLeaseOf = (id: string, policy: string) =>
        Effect.gen(function* () {
          yield* kernel.invoke(poolsCreate, { id, policy }).pipe(as(alice))
          yield* kernel.invoke(poolsJoin, { pool: id }).pipe(as(bob))
          yield* kernel.invoke(poolsJoin, { pool: id }).pipe(as(carol))
          const cheaper = yield* kernel.invoke(poolsOffer, { pool: id, offer: { capacity: scriptedCapacity, price: 0.5 } }).pipe(as(alice))
          const dearer = yield* kernel.invoke(poolsOffer, { pool: id, offer: { capacity: scriptedCapacity, price: 1 } }).pipe(as(bob))
          const first = yield* kernel.invoke(poolsLease, { pool: id, need: modelNeed }).pipe(as(carol))
          assert.strictEqual(first.offer, cheaper.id, 'with nobody having given anything yet, the cheaper offer wins the tie')
          yield* kernel.invoke(poolsUse, { pool: id, lease: first.id, use: ask('hello') }).pipe(as(carol))
          yield* kernel.invoke(poolsRelease, { pool: id, lease: first.id }).pipe(as(carol))
          const ledger = yield* kernel.invoke(poolsLedger, { pool: id }).pipe(as(carol))
          const aliceRow = ledger.rows.find(row => row.member === 'alice')
          assert.isAbove(aliceRow?.given ?? 0, 0, 'the use was credited to alice, so she has given in this pool')
          const second = yield* kernel.invoke(poolsLease, { pool: id, need: modelNeed }).pipe(as(carol))

          return { cheaper: cheaper.id, dearer: dearer.id, second: second.offer }
        })
      const fair = yield* secondLeaseOf('fair', 'fair-share')
      assert.strictEqual(fair.second, fair.dearer, 'fair-share hands the next lease to bob, who gave nothing')
      const plain = yield* secondLeaseOf('plain', 'cheapest')
      assert.strictEqual(plain.second, plain.cheaper, 'cheapest has no memory: it takes the cheaper offer again')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
