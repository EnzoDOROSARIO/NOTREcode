import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Fiber, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { threadsFacts } from '../src/facts-contracts.ts'
import { readFacts } from '../src/ui/thread-list.ts'

/**
 * 2026-12-23: a new tab's thread list stayed blank for half a second with every answer already there. An empty facts read
 * held the slot for the burst wait, then the first real one waited again.
 */

const Asked = Schema.Struct({ threads: Schema.Array(Schema.String) })

/** Answers `threads.facts` with no facts and records the threads each call asked for. */
const recording = (asked: Array<ReadonlyArray<string>>): KernelClient['Service'] => ({
  participant: { id: 'local', kind: 'human' },
  invoke: (operation, input) =>
    Effect.suspend(() => {
      if (operation.id !== threadsFacts.id) return Effect.die(`no ${operation.id} in this test`)
      asked.push(Schema.decodeUnknownSync(Asked)(input).threads)
      return Schema.decodeUnknownEffect(operation.output)({ facts: [] }).pipe(Effect.orDie)
    }),
  invokeById: operation => Effect.die(`no ${operation} in this test`),
  stream: operation => Stream.die(`no ${operation.id} in this test`),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

const collected = (asked: Array<ReadonlyArray<string>>, wanted: string, first: boolean) =>
  Stream.runCollect(readFacts([wanted, 0], first)).pipe(
    Effect.map(messages => Array.from(messages, message => message._tag)),
    Effect.provideService(KernelClient, recording(asked)),
  )

describe("the thread list's facts reads", () => {
  it.effect('the first read asks at once: the clock never moves', () =>
    Effect.gen(function* () {
      const asked: Array<ReadonlyArray<string>> = []
      assert.deepStrictEqual(yield* collected(asked, 'a,b', true), ['ReadingFacts', 'LoadedFacts'])
      assert.deepStrictEqual(asked, [['a', 'b']])
    }),
  )

  it.effect('no row wanted holds nothing and asks nothing', () =>
    Effect.gen(function* () {
      const asked: Array<ReadonlyArray<string>> = []
      assert.deepStrictEqual(yield* collected(asked, '', false), [])
      assert.deepStrictEqual(asked, [])
    }),
  )

  it.effect('a later read still waits out a burst', () =>
    Effect.gen(function* () {
      const asked: Array<ReadonlyArray<string>> = []
      const reading = yield* Effect.forkChild(collected(asked, 'a', false))
      yield* TestClock.adjust('249 millis')
      assert.deepStrictEqual(asked, [])
      yield* TestClock.adjust('1 millis')
      yield* Fiber.join(reading)
      assert.deepStrictEqual(asked, [['a']])
    }),
  )
})
