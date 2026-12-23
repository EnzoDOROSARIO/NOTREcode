import { assert, describe, it } from '@effect/vitest'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect, Queue, Schedule, Stream } from 'effect'
import { type AccountChange, accountsAdd, accountsDisable, accountsObserveRateLimits, accountsRemove, accountsWatch } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * Owner, 2026-12-23: a chip showed 6 % left while the stored reading said 3 %. Two servers drive turns on one database,
 * and each announced only its own writes: a page on one never heard the reading a turn on the other had saved.
 * `rebuild` is that second server: the same plugins, built again over the same database.
 */

const window = (usedPercent: number) => ({ id: 'five_hour', usedPercent, resetsAt: 1_900_000_000_000, status: 'allowed' as const })

/** The changes a page on `here` hears, once the watch is known to follow the other server's writes. */
const heardFrom = (input: { readonly here: KernelShape; readonly other: KernelShape; readonly account: string }) =>
  Effect.gen(function* () {
    const heard = yield* Queue.unbounded<AccountChange>()
    yield* Effect.forkScoped(input.here.stream(accountsWatch, {}).pipe(Stream.runForEach(change => Queue.offer(heard, change))))
    let used = 10
    // The watch goes live some scheduler turns after it starts: the other server reads a new number until one is heard.
    const first = yield* Effect.raceFirst(
      Queue.take(heard),
      Effect.suspend(() => input.other.invoke(accountsObserveRateLimits, { account: input.account, windows: [window((used += 1))] })).pipe(
        Effect.repeat(Schedule.spaced('250 millis')),
        Effect.andThen(Effect.never),
      ),
    )

    return { heard, first }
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
      const { heard, first } = yield* heardFrom({ here: kernel, other, account: 'claude-a' })
      assert.deepStrictEqual(first, { account: 'claude-a', change: 'state' })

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
      const { heard } = yield* heardFrom({ here: kernel, other, account: 'claude-b' })

      yield* kernel.invoke(accountsDisable, { account: 'claude-a' })
      // Read after that write, so a second announcement of it would come with or before this one.
      yield* other.invoke(accountsDisable, { account: 'claude-b' })
      const taken = yield* until(heard, 'claude-b', 'updated')
      assert.strictEqual(taken.filter(each => each.account === 'claude-a').length, 1)
    }),
  )
})
