import { assert, describe, it } from '@effect/vitest'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Fiber, Ref, Stream, SubscriptionRef } from 'effect'
import { TestClock } from 'effect/testing'
import { bellChanges } from '../src/ui/bell.ts'
import { panelChanges } from '../src/ui/notifications.ts'

/**
 * `inbox.changes` replays nothing, so a question asked while the page was cut off reached neither the bell nor an open
 * Notifications panel: both kept the count they drew before, until the next change or a reload.
 */
describe('the notifications after a dropped connection', () => {
  for (const [name, changes] of [
    ['the bell', bellChanges],
    ['the open panel', panelChanges],
  ] as const)
    it.effect(`${name} reads again when it is back, once, and not when the page first connects`, () =>
      Effect.gen(function* () {
        const status = yield* SubscriptionRef.make<ConnectionStatus>('connected')
        const signals = yield* Ref.make(0)
        const client = KernelClient.of({
          participant: { id: 'alice', kind: 'human' },
          invoke: () => Effect.die('the signals read nothing'),
          invokeById: () => Effect.die('the signals read nothing'),
          stream: () => Stream.never,
          generations: Stream.empty,
          status: SubscriptionRef.changes(status),
          nextAttempt: Stream.empty,
          retryNow: Effect.void,
          protocol: Effect.succeed(2),
          backlog: Effect.succeed({ streams: 0, queued: 0 }),
        })
        const following = yield* Stream.runForEach(changes, () => Ref.update(signals, count => count + 1)).pipe(
          Effect.provideService(KernelClient, client),
          Effect.forkChild,
        )
        yield* TestClock.adjust('1 second')
        assert.strictEqual(yield* Ref.get(signals), 0, 'the first connection')
        yield* SubscriptionRef.set(status, 'reconnecting')
        yield* TestClock.adjust('1 second')
        assert.strictEqual(yield* Ref.get(signals), 0, 'nothing to read while no server answers')
        yield* SubscriptionRef.set(status, 'connected')
        yield* TestClock.adjust('1 second')
        yield* Fiber.interrupt(following)
        assert.strictEqual(yield* Ref.get(signals), 1, 'one read once the server is back')
      }),
    )
})
