import { assert, describe, it } from '@effect/vitest'
import type { PlacementFacts } from '@notrecode/threads/facts'
import { Deferred, Effect, Fiber, Option } from 'effect'
import { KeptPlacements } from '../src/kept-placements.ts'

const factsOf = (thread: string, state: PlacementFacts['state']): PlacementFacts => ({
  thread,
  state,
  pinned: false,
  done: false,
  snoozedUntil: null,
  settled: false,
  parent: null,
  waitingOn: '',
  inLine: false,
  empty: false,
  wake: null,
  backgroundJobs: 0,
  waitReason: '',
  startedAt: null,
  endedAt: null,
  newestSeq: 1,
})

const fixture = () => {
  const states = new Map<string, PlacementFacts['state']>([
    ['a', 'idle'],
    ['b', 'idle'],
  ])
  const asked: Array<string> = []
  const kept = KeptPlacements.make()
  const look = kept
    .of(['a', 'b'], missing =>
      Effect.sync(() => {
        asked.push(missing.join(' '))
        return Option.some(missing.map(thread => factsOf(thread, states.get(thread) ?? 'idle')))
      }),
    )
    .pipe(Effect.map(found => [...found.values()].map(facts => `${facts.thread} ${facts.state}`).toSorted()))

  return { states, asked, kept, look }
}

describe('the kept states of the subagents a page shows', () => {
  it.effect('reads only the subagent that moved', () =>
    Effect.gen(function* () {
      const { states, asked, kept, look } = fixture()
      assert.deepStrictEqual(yield* look, ['a idle', 'b idle'])
      states.set('a', 'working')
      kept.forget(['a'])
      assert.deepStrictEqual(yield* look, ['a working', 'b idle'])
      yield* look
      assert.deepStrictEqual(asked, ['a b', 'a'])
    }),
  )

  it.effect('does not keep an answer that was read while the subagent moved', () =>
    Effect.gen(function* () {
      const { states, kept, look } = fixture()
      const started = yield* Deferred.make<void>()
      const go = yield* Deferred.make<void>()
      const slow = yield* kept
        .of(['a'], () =>
          Effect.gen(function* () {
            const before = [factsOf('a', 'idle')]
            yield* Deferred.succeed(started, undefined)
            yield* Deferred.await(go)

            return Option.some(before)
          }),
        )
        .pipe(Effect.forkChild)
      yield* Deferred.await(started)
      states.set('a', 'working')
      kept.forget(['a'])
      yield* Deferred.succeed(go, undefined)
      yield* Fiber.join(slow)
      assert.deepStrictEqual(yield* look, ['a working', 'b idle'])
    }),
  )

  it.effect('keeps nothing of a read that failed', () =>
    Effect.gen(function* () {
      const { kept, look } = fixture()
      const failed = yield* kept.of(['a', 'b'], () => Effect.succeed(Option.none()))
      assert.strictEqual(failed.size, 0)
      assert.deepStrictEqual(yield* look, ['a idle', 'b idle'])
    }),
  )
})
