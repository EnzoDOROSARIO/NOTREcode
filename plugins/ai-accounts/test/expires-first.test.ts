import { assert, describe, it } from '@effect/vitest'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { accountsAdd, accountsObserveRateLimits, accountsSelect, accountsStatus } from '../src/contracts.ts'
import { accountsKernel, fakeCli, scratch } from './harness.ts'

const hour = 60 * 60_000

const week = (kernel: KernelShape, account: string, usedPercent: number, resetsAt: number) =>
  kernel.invoke(accountsObserveRateLimits, {
    account,
    windows: [{ id: 'seven_day', usedPercent, resetsAt, status: usedPercent >= 100 ? 'rejected' : 'allowed' }],
  })

const picked = (kernel: KernelShape) => Effect.map(kernel.invoke(accountsSelect, { kind: 'claude' }), selection => selection.account.id)

const accountsOf = (strategy?: string) =>
  Effect.gen(function* () {
    const { kernel } = yield* accountsKernel({ accounts: { probeOnSelect: false, ...(strategy === undefined ? {} : { strategy }) } })
    yield* kernel.invoke(accountsAdd, { id: 'later', kind: 'claude', priority: 0 })
    yield* kernel.invoke(accountsAdd, { id: 'soon', kind: 'claude', priority: 1 })
    yield* week(kernel, 'later', 57, 93 * hour)
    yield* week(kernel, 'soon', 61, 32 * hour)

    return kernel
  })

describe('the expires-first account order', () => {
  it.effect('is off by default, and picks the week that is lost soonest once chosen', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* picked(yield* accountsOf()), 'later')
      assert.strictEqual(yield* picked(yield* accountsOf('expires-first')), 'soon')
    }),
  )

  it.effect('leaves a spent account, and no longer counts a week whose reset has passed', () =>
    Effect.gen(function* () {
      const spent = yield* accountsOf('expires-first')
      yield* week(spent, 'soon', 100, 32 * hour)
      assert.strictEqual(yield* picked(spent), 'later')

      const reset = yield* accountsOf('expires-first')
      yield* TestClock.adjust(33 * hour)
      assert.strictEqual(yield* picked(reset), 'later')
    }),
  )

  it.effect('counts a sign-in that ends before the reset as the end', () =>
    Effect.gen(function* () {
      const where = yield* scratch
      const { kernel } = yield* accountsKernel({
        accounts: {
          probeOnSelect: false,
          strategy: 'expires-first',
          cli: fakeCli(where.fakeCli, { 'cc-ending': { loggedIn: true, loginExpiresAt: new Date(10 * hour).toISOString() } }),
        },
      })
      yield* kernel.invoke(accountsAdd, { id: 'cc-lasting', kind: 'claude', priority: 0 })
      yield* kernel.invoke(accountsAdd, { id: 'cc-ending', kind: 'claude', priority: 1 })
      yield* week(kernel, 'cc-lasting', 50, 100 * hour)
      yield* week(kernel, 'cc-ending', 60, 100 * hour)
      assert.strictEqual(yield* picked(kernel), 'cc-lasting')
      yield* kernel.invoke(accountsStatus, { account: 'cc-ending' })
      assert.strictEqual(yield* picked(kernel), 'cc-ending')
    }),
  )

  it.effect('keeps a thread on the account whose cache still holds it', () =>
    Effect.gen(function* () {
      const kernel = yield* accountsOf('expires-first')
      const turn = { agent: 'claude-code', threadId: 't1', exclude: [] } as const
      assert.strictEqual((yield* kernel.invoke(agentExternalAccount, { ...turn, warmAccount: 'later' })).account, 'later')
      assert.strictEqual((yield* kernel.invoke(agentExternalAccount, turn)).account, 'soon')
    }),
  )
})
