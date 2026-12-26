// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schema, Stream, SubscriptionRef } from 'effect'
import { TestClock } from 'effect/testing'
import { liveAccounts } from '../src/ui/panel-state.ts'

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
      let reads = 0
      const client = KernelClient.of({
        participant: { id: 'alice', kind: 'human' },
        invoke: operation =>
          Effect.suspend(() => {
            reads += 1

            return Schema.decodeUnknownEffect(operation.output)([]).pipe(Effect.orDie)
          }),
        invokeById: () => Effect.die('the list is read by its operation'),
        stream: () => Stream.never,
        generations: Stream.empty,
        status: SubscriptionRef.changes(status),
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      yield* liveAccounts.pipe(
        Stream.runDrain,
        Effect.provideService(KernelClient, client),
        Effect.provideService(IslandParams, IslandParams.of({})),
        Effect.forkScoped,
      )
      yield* pass
      assert.strictEqual(reads, 1, 'the first connection adds nothing to the first read')
      yield* SubscriptionRef.set(status, 'reconnecting')
      yield* pass
      assert.strictEqual(reads, 1, 'nothing to read while no server answers')
      yield* SubscriptionRef.set(status, 'connected')
      yield* pass
      assert.strictEqual(reads, 2, 'one read once the server is back')
    }),
  )
})
