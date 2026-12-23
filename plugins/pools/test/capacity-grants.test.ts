import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { TestClock } from 'effect/testing'
import { PoolsFailure } from '../src/contracts.ts'
import { CurrentLease, withLease } from '../src/lease-context.ts'
import { type GrantVerdict, makeStore, type StoredGrant } from '../src/store.ts'

/** A store on its own SQLite file, kept alive for the test: grants are a table, not a value the test can fake. */
const scratchStore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-pools-grants-' })
  const services = yield* Layer.build(SqlitePlatform.node({ filename: path.join(directory, 'pools.sqlite') }))
  return yield* makeStore.pipe(Effect.provideContext(services))
})

/** A grant as the coordinator stores it: what it bounds and how its capacity runs out. */
const grantOf = (input: Pick<StoredGrant, 'id' | 'member'> & { readonly offer: string; readonly grant: StoredGrant['grant'] }): StoredGrant => ({
  ...input,
  pool: 'team',
  createdAt: 0,
})

describe('capacity grants', () => {
  it.effect("a percent grant lends its share of the lender's window and refuses the unit past it", () =>
    Effect.gen(function* () {
      const store = yield* scratchStore
      yield* store.putGrant(grantOf({ id: 'g-share', member: 'alice', offer: 'offer-share', grant: { _tag: 'Percent', of: 'window', percent: 25 } }))

      // 25% of a 100-unit plan window is 25 units: the borrower spends them one at a time.
      const window = { limit: 100 }
      for (let unit = 1; unit <= 25; unit++) {
        const admitted = yield* store.useGrant({ id: 'g-share', units: 1, window })
        assert.strictEqual(admitted._tag, 'Admitted', `unit ${unit} is inside the grant's share`)
        assert.deepInclude(admitted, { allowance: 25, spent: unit, remaining: 25 - unit })
      }
      const past = yield* store.useGrant({ id: 'g-share', units: 1, window })
      assert.strictEqual(past._tag, 'Refused')
      assert.deepInclude(past, { reason: 'spent' })
      assert.include(past._tag === 'Refused' ? past.message : '', '25%')
      assert.include(past._tag === 'Refused' ? past.message : '', 'accounts.quota', 'the refusal names how to see when the window resets')

      // The window still has 75 units, so the lender's own 100 is untouched: only the share is spent.
      assert.deepStrictEqual(
        yield* store.grantSpends('g-share'),
        Array.from({ length: 25 }, () => ({ at: 0, units: 1 })),
      )

      // A window whose size the account does not report cannot be shared: refuse before anything is spent.
      yield* store.putGrant(grantOf({ id: 'g-blind', member: 'alice', offer: 'offer-blind', grant: { _tag: 'Percent', of: 'window', percent: 50 } }))
      const blind = yield* store.useGrant({ id: 'g-blind', units: 1 })
      assert.deepInclude(blind, { reason: 'window' })
      assert.include(blind._tag === 'Refused' ? blind.message : '', 'Fixed', 'the refusal names the grant that works without a reading')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('a recurring grant refuses past its amount and resets on the period boundary', () =>
    Effect.gen(function* () {
      const store = yield* scratchStore
      yield* store.putGrant(grantOf({ id: 'g-daily', member: 'alice', offer: 'offer-daily', grant: { _tag: 'Recurring', amount: 10, every: 'day' } }))

      for (let unit = 1; unit <= 10; unit++) {
        assert.strictEqual((yield* store.useGrant({ id: 'g-daily', units: 1 }))._tag, 'Admitted', `unit ${unit} is inside the day's allowance`)
      }
      const eleventh = yield* store.useGrant({ id: 'g-daily', units: 1 })
      assert.strictEqual(eleventh._tag, 'Refused')
      assert.deepInclude(eleventh, { reason: 'spent' })
      assert.include(eleventh._tag === 'Refused' ? eleventh.message : '', 'every day')

      // The next UTC day is a new allowance: the same grant admits again, and only spends since then count.
      yield* TestClock.adjust('1 day')
      const afterMidnight = yield* store.useGrant({ id: 'g-daily', units: 10 })
      assert.deepInclude(afterMidnight, { allowance: 10, spent: 10, remaining: 0 })
      assert.deepStrictEqual(yield* store.grantSpends('g-daily'), [...Array.from({ length: 10 }, () => ({ at: 0, units: 1 })), { at: 86_400_000, units: 10 }])
      assert.strictEqual((yield* store.useGrant({ id: 'g-daily', units: 1 }))._tag, 'Refused', 'the new allowance is spent again')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('the ledger records which grant a spend counted against, and the lease slot names it', () =>
    Effect.gen(function* () {
      const store = yield* scratchStore
      yield* store.putGrant(grantOf({ id: 'g-alice', member: 'alice', offer: 'offer-alice', grant: { _tag: 'Fixed', amount: 5 } }))
      yield* store.putGrant(grantOf({ id: 'g-bob', member: 'bob', offer: 'offer-bob', grant: { _tag: 'Fixed', amount: 9 } }))

      // A spend made under a lease counts against the grant the slot carries, never against the other member's.
      const spendUnderLease = (units: number): Effect.Effect<GrantVerdict, PoolsFailure> =>
        Effect.gen(function* () {
          const slot = yield* CurrentLease
          if (slot?.grant === undefined) return yield* Effect.die(new Error('the lease slot carries the grant'))
          return yield* store.useGrant({ id: slot.grant, units })
        })
      const slot = { pool: 'team', lease: 'lease-1', holder: 'alice', grant: 'g-alice', record: () => Effect.void }
      assert.deepInclude(yield* spendUnderLease(3).pipe(withLease(slot)), { _tag: 'Admitted', allowance: 5, spent: 3, remaining: 2 })
      assert.deepStrictEqual(yield* store.grantSpends('g-alice'), [{ at: 0, units: 3 }])
      assert.deepStrictEqual(yield* store.grantSpends('g-bob'), [])

      // The fixed amount is spent once and stays spent: 2 are left, and the next unit is refused.
      assert.strictEqual((yield* spendUnderLease(2).pipe(withLease(slot)))._tag, 'Admitted')
      const past = yield* spendUnderLease(1).pipe(withLease(slot))
      assert.deepInclude(past, { reason: 'spent' })
      assert.include(past._tag === 'Refused' ? past.message : '', 'once', 'the refusal says a fixed grant does not renew')
      assert.deepStrictEqual(yield* store.grantSpends('g-bob'), [])

      // Bob's grant is untouched by Alice's spends.
      assert.deepInclude(yield* store.useGrant({ id: 'g-bob', units: 9 }), { _tag: 'Admitted', spent: 9, remaining: 0 })

      const unknown = yield* store.useGrant({ id: 'g-missing', units: 1 })
      assert.deepInclude(unknown, { reason: 'unknown-grant' })
      assert.include(unknown._tag === 'Refused' ? unknown.message : '', 'pools.lease', 'an unknown grant names the command that stores one')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
