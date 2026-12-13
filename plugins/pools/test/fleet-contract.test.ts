import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { AccountStoreFailure, accountsList } from '@notrecode/ai-accounts/contracts'
import type { fleetRun } from '@notrecode/fleet/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { poolsCreate, poolsJoin, poolsOffer } from '../src/contracts.ts'
import { FleetRunOutput } from '../src/plugin.ts'
import { as, human, localInstallation } from './harness.ts'

/**
 * The operations pools calls belong to other plugins. Two things have to hold when one of them changes: an answer the
 * pool reads must still have the fields it reads (a reshape in the owner's contract then breaks this file at typecheck,
 * not at run time inside a receipt), and a failure the owner reports must not read as "no data" and let a use through.
 */

const alice = human('alice')
const bob = human('bob')

type FleetAnswer = typeof fleetRun.output.Type
type PoolAnswer = typeof FleetRunOutput.Type

/** Every field `fleet.run` answers with is one the pool decodes: a rename or a new field in fleet's contract breaks here. */
type UnreadFleetFields = Exclude<keyof FleetAnswer['result'], keyof PoolAnswer['result']>
const everyFleetFieldIsDecoded: [UnreadFleetFields] extends [never] ? true : false = true

/** And the pool decodes what fleet answers: a widened field in fleet's contract breaks this assignment. */
const decodes = (answer: FleetAnswer): PoolAnswer => answer

/** An `accounts.list` whose store cannot be read: a real typed failure, not a missing plugin. */
const accountsThatFail = definePlugin({
  id: 'accounts-fail',
  version: '1.0.0',
  operations: [accountsList],
  setup: Effect.succeed([
    contribute(accountsList).impl({
      name: 'fail',
      run: () =>
        Effect.fail(new AccountStoreFailure({ message: 'the accounts database is locked', hint: 'Wait for the other `notre` process to finish, then retry.' })),
    }),
  ]),
})

describe('the owner contracts pools calls', () => {
  it('fleet.run still answers every field the pool charges a command from', () => {
    assert.isTrue(everyFleetFieldIsDecoded)
    assert.isFunction(decodes)
  })

  it.effect('an accounts.list that fails refuses the offer instead of pricing it without a reading', () =>
    Effect.gen(function* () {
      const kernel = yield* localInstallation({ plugins: [accountsThatFail] })
      yield* kernel.invoke(poolsCreate, { id: 'team' }).pipe(as(alice))
      yield* kernel.invoke(poolsJoin, { pool: 'team' }).pipe(as(bob))
      const offered = yield* Effect.exit(
        kernel
          .invoke(poolsOffer, {
            pool: 'team',
            offer: { capacity: { _tag: 'Model', provider: 'scripted', model: 'scripted/*', account: 'scripted-1', billing: 'api' } },
          })
          .pipe(as(bob)),
      )
      assert.isTrue(offered._tag === 'Failure', 'accounts.list failing must refuse the offer, not pass the terms check')
      assert.include(JSON.stringify(offered), 'accounts.list')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
