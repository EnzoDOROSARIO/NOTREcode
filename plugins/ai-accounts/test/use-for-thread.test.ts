import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { accountsAdd, accountsMarkRefused, accountsSelect, accountsThread, accountsUseForThread } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

describe('accounts.useForThread', () => {
  it.effect("leads the thread's routing under any strategy, holds while it is spent, and lets go on release", () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'high', kind: 'claude', priority: 0 })
      yield* kernel.invoke(accountsAdd, { id: 'low', kind: 'claude', priority: 2 })
      const select = (thread: string) => kernel.invoke(accountsSelect, { kind: 'claude', thread }).pipe(Effect.map(found => found.account.id))
      assert.strictEqual(yield* select('t'), 'high', 'priority routes to the first account')

      assert.deepStrictEqual(yield* kernel.invoke(accountsUseForThread, { thread: 't', account: 'low' }), {
        thread: 't',
        kind: 'claude',
        account: 'low',
        pinned: true,
      })
      assert.strictEqual(yield* select('t'), 'low', "the person's choice leads under priority")
      assert.strictEqual(yield* select('other'), 'high', 'only for that thread')
      assert.deepStrictEqual((yield* kernel.invoke(accountsThread, { thread: 't' })).accounts, [{ kind: 'claude', account: 'low', pinned: true }])

      // Spent: another account stands in, and the choice is still there for when it resets.
      yield* kernel.invoke(accountsMarkRefused, { account: 'low', refusal: 'quota', message: 'usage limit reached' })
      assert.strictEqual(yield* select('t'), 'high')
      assert.deepStrictEqual((yield* kernel.invoke(accountsThread, { thread: 't' })).accounts, [{ kind: 'claude', account: 'low', pinned: true }])

      yield* kernel.invoke(accountsUseForThread, { thread: 't', account: 'low', release: true })
      assert.strictEqual(yield* select('t'), 'high')
      assert.deepStrictEqual((yield* kernel.invoke(accountsThread, { thread: 't' })).accounts, [{ kind: 'claude', account: 'high', pinned: false }])
      const missing = yield* Effect.flip(kernel.invoke(accountsUseForThread, { thread: 't', account: 'nobody' }))
      assert.strictEqual(missing._tag, 'AccountNotFound')
    }),
  )
})
