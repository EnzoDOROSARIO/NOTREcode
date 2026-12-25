import { assert, describe, it } from '@effect/vitest'
import { onFollowing } from '@notrecode/kernel/following'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Deferred, Effect, Queue, Stream } from 'effect'
import { type AccountChange, accountsAdd, accountsDisable, accountsObserveRateLimits, accountsRemove, accountsWatch } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * Owner, 2026-12-23: a chip showed 6 % left while the stored reading said 3 %. Two servers drive turns on one database,
 * and each announced only its own writes: a page on one never heard the reading a turn on the other had saved.
 * `rebuild` is that second server: the same plugins, built again over the same database.
 */

const window = (usedPercent: number) => ({ id: 'five_hour', usedPercent, resetsAt: 1_900_000_000_000, status: 'allowed' as const })

/** The changes a page on `here` hears, once the watch says it follows. */
const heardFrom = (here: KernelShape) =>
  Effect.gen(function* () {
    const heard = yield* Queue.unbounded<AccountChange>()
    const follows = yield* Deferred.make<void>()
    yield* here.stream(accountsWatch, {}).pipe(
      onFollowing(accountsWatch.id, Effect.asVoid(Deferred.succeed(follows, undefined))),
      Stream.runForEach(change => Queue.offer(heard, change)),
      Effect.forkScoped,
    )
    yield* Deferred.await(follows)

    return heard
  })

/** Takes changes until `account` has one of `change`, and answers every one taken. */
const until = (heard: Queue.Dequeue<AccountChange>, account: string, change: AccountChange['change']) =>
  Effect.gen(function* () {
    const taken: Array<AccountChange> = []
    while (!taken.some(each => each.account === account && each.change === change)) taken.push(yield* Queue.take(heard))

    return taken
  })

describe('accounts.watch across the servers of one installation', () => {
  it.live('announces what another server stored: a reading, a switch, a new account, a removal', () =>
    Effect.gen(function* () {
      const { kernel, rebuild } = yield* accountsKernel({ accounts: { followOtherServersMs: 20 } })
      const other = yield* rebuild
      yield* kernel.invoke(accountsAdd, { id: 'claude-a', kind: 'claude' })
      const heard = yield* heardFrom(kernel)
      // Written once: a watch that said it follows misses no change of the other server.
      yield* other.invoke(accountsObserveRateLimits, { account: 'claude-a', windows: [window(11)] })
      assert.deepStrictEqual(yield* Queue.take(heard), { account: 'claude-a', change: 'state' })

      yield* other.invoke(accountsDisable, { account: 'claude-a' })
      yield* until(heard, 'claude-a', 'updated')
      yield* other.invoke(accountsAdd, { id: 'claude-b', kind: 'claude' })
      yield* until(heard, 'claude-b', 'added')
      yield* other.invoke(accountsRemove, { account: 'claude-b', confirm: true })
      yield* until(heard, 'claude-b', 'removed')
    }),
  )

  it.live('announces its own write once', () =>
    Effect.gen(function* () {
      const { kernel, rebuild } = yield* accountsKernel({ accounts: { followOtherServersMs: 20 } })
      const other = yield* rebuild
      yield* kernel.invoke(accountsAdd, { id: 'claude-a', kind: 'claude' })
      yield* kernel.invoke(accountsAdd, { id: 'claude-b', kind: 'claude' })
      const heard = yield* heardFrom(kernel)

      yield* kernel.invoke(accountsDisable, { account: 'claude-a' })
      // Read after that write, so a second announcement of it would come with or before this one.
      yield* other.invoke(accountsDisable, { account: 'claude-b' })
      const taken = yield* until(heard, 'claude-b', 'updated')
      assert.strictEqual(taken.filter(each => each.account === 'claude-a').length, 1)
    }),
  )
})
