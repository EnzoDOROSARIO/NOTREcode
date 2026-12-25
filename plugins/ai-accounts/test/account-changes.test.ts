import { assert, describe, it } from '@effect/vitest'
import { onFollowing } from '@notrecode/kernel/following'
import { definePlugin } from '@notrecode/kernel/plugin'
import { awaitEvent, runKind, runsPlugin, runsSignal, runsStart, WaitOutcome } from '@notrecode/runs'
import { Deferred, Effect, Fiber, Queue, Schema, Stream } from 'effect'
import { type AccountChange, accountsAdd, accountsDisable, accountsObserveRateLimits, accountsSelect, accountsWatch } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * Idle for 5 minutes, a live page read `accounts.list` and `accounts.working` 21 times each (20 duplicates): every
 * refresh announced each account it re-read as a `state` change even when only the reading's time moved, every routed
 * turn re-announced its thread's account, and the chips followed `runs.watch` to learn who works. Now a write that
 * changes nothing is not sent, a reading that only moved its time is `checked`, and the server announces `working`
 * itself when an account's running threads change.
 */

const turnsPlugin = definePlugin({
  id: 'fixture-turns',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.turn',
      description: 'Waits for the done event.',
      input: Schema.Struct({}),
      output: WaitOutcome,
      run: () => awaitEvent('done', { key: 'signal' }),
    }),
  ),
})

const window = { id: 'five_hour', usedPercent: 40, resetsAt: 1_900_000_000_000, status: 'allowed' as const }

describe('accounts.watch announces only what changed', () => {
  it.live('a repeated reading is checked, a repeated route says nothing', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel()
      yield* kernel.invoke(accountsAdd, { id: 'claude-a', kind: 'claude', displayName: 'Claude A' })
      const seen = yield* Effect.forkScoped(
        kernel.stream(accountsWatch, {}).pipe(
          Stream.takeUntil(change => change.change === 'updated'),
          Stream.runCollect,
        ),
      )
      yield* Effect.yieldNow
      yield* kernel.invoke(accountsObserveRateLimits, { account: 'claude-a', windows: [window] })
      yield* kernel.invoke(accountsObserveRateLimits, { account: 'claude-a', windows: [window] })
      yield* kernel.invoke(accountsSelect, { kind: 'claude', thread: 't' })
      yield* kernel.invoke(accountsSelect, { kind: 'claude', thread: 't' })
      yield* kernel.invoke(accountsDisable, { account: 'claude-a' })
      const changes: ReadonlyArray<AccountChange> = yield* Fiber.join(seen)
      // Each reading saves its quota and its sign-in; the second pair only moved their time.
      assert.deepStrictEqual(
        changes.map(change => change.change),
        ['state', 'state', 'checked', 'checked', 'state', 'updated'],
      )
    }),
  )

  it.live('a run starting or ending for a routed thread announces its account working', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [runsPlugin(), turnsPlugin] })
      yield* kernel.invoke(accountsAdd, { id: 'first', kind: 'claude', priority: 0 })
      yield* kernel.invoke(accountsSelect, { kind: 'claude', thread: 'a' })
      const working = yield* Queue.unbounded<string>()
      const follows = yield* Deferred.make<void>()
      yield* kernel.stream(accountsWatch, {}).pipe(
        onFollowing(accountsWatch.id, Effect.asVoid(Deferred.succeed(follows, undefined))),
        Stream.filter(change => change.change === 'working'),
        Stream.runForEach(change => Queue.offer(working, change.account)),
        Effect.forkScoped,
      )
      // Once the watch says it follows, it hears the runs too: the first start is announced, without a second try.
      yield* Deferred.await(follows)
      yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: {}, threadId: 'unrouted', runId: 'turn-unrouted' })
      yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: {}, threadId: 'a', runId: 'turn-a' })
      const started = yield* Queue.take(working)
      yield* kernel.invoke(runsSignal, { event: 'done', runId: 'turn-a' })
      const ended = yield* Queue.take(working)
      assert.deepStrictEqual([started, ended], ['first', 'first'])
    }),
  )
})
