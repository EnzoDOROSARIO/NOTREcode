import { assert, describe, it } from '@effect/vitest'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Fiber, Ref, Stream, SubscriptionRef } from 'effect'
import { TestClock } from 'effect/testing'
import { accountChanges } from '../src/ui/account-changes.ts'

/** A second, in steps: a change passes a few fibers before its wait starts, and one jump of the clock would end before that. */
const pass = Effect.repeat(TestClock.adjust('50 millis'), { times: 20 })

/**
 * Owner 2026-12-24: an open page kept an account's old reading after a server restart. A change made while no server
 * answered reaches no watch, so the view reads again once the connection is back.
 */
describe('the account views after a dropped connection', () => {
  it.effect('read again when it is back, once, and not when the page first connects', () =>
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
      const following = yield* accountChanges(() => true).pipe(
        Stream.runForEach(() => Ref.update(signals, count => count + 1)),
        Effect.provideService(KernelClient, client),
        Effect.forkChild,
      )
      yield* pass
      assert.strictEqual(yield* Ref.get(signals), 0, 'the first connection')
      yield* SubscriptionRef.set(status, 'reconnecting')
      yield* pass
      assert.strictEqual(yield* Ref.get(signals), 0, 'nothing to read while no server answers')
      yield* SubscriptionRef.set(status, 'connected')
      yield* pass
      yield* Fiber.interrupt(following)
      assert.strictEqual(yield* Ref.get(signals), 1, 'one read once the server is back')
    }),
  )
})
