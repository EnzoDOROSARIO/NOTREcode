import { assert, describe, it } from '@effect/vitest'
import { Effect, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { CommandBundle, type StaleBundle, type Waiting } from '../src/command-bundle.ts'

const staleAt = (head: string): StaleBundle => ({ commit: 'a', head, behind: 1, files: ['plugins/a/src/view.ts'] })

/** A look at a bundle whose state, room and build outcome the test sets; `builds` lists the commits built. */
const world = Effect.gen(function* () {
  const stale = yield* Ref.make<StaleBundle | null>(staleAt('b'))
  const room = yield* Ref.make(true)
  const problem = yield* Ref.make<string | null>(null)
  const builds = yield* Ref.make<ReadonlyArray<string | null>>([])
  const reports = yield* Ref.make<ReadonlyArray<string>>([])
  const waiting = yield* Ref.make<Waiting | null>(null)
  const look = CommandBundle.look({
    waiting,
    stale: Ref.get(stale),
    settle: Effect.succeed('5 minutes'),
    room: Ref.get(room),
    build: Effect.gen(function* () {
      const bundle = yield* Ref.get(stale)
      yield* Ref.update(builds, all => [...all, bundle?.head ?? null])
      const failed = yield* Ref.get(problem)
      if (failed === null) yield* Ref.set(stale, null)

      return failed
    }),
    report: event => Ref.update(reports, all => [...all, event.status]),
  })
  const minutes = (count: number) => Effect.forEach(Array.from({ length: count }), () => Effect.andThen(TestClock.adjust('1 minute'), look), { discard: true })

  return { stale, room, problem, builds: Ref.get(builds), reports: Ref.get(reports), look, minutes }
})

describe('the later build of the notre command', () => {
  it.effect('waits until the checkout stood still, so a train of updates costs one build', () =>
    Effect.gen(function* () {
      const { stale, builds, look, minutes } = yield* world
      yield* look
      yield* minutes(4)
      yield* Ref.set(stale, staleAt('c'))
      yield* minutes(5)
      assert.deepStrictEqual(yield* builds, [])
      yield* minutes(1)
      assert.deepStrictEqual(yield* builds, ['c'])
      yield* minutes(20)
      assert.deepStrictEqual(yield* builds, ['c'])
    }),
  )

  it.effect('waits for room, and builds at the first look that has it', () =>
    Effect.gen(function* () {
      const { room, builds, look, minutes } = yield* world
      yield* Ref.set(room, false)
      yield* look
      yield* minutes(60)
      assert.deepStrictEqual(yield* builds, [])
      yield* Ref.set(room, true)
      yield* minutes(1)
      assert.deepStrictEqual(yield* builds, ['b'])
    }),
  )

  it.effect('tells once that a build failed, tries again only at the next commit, and tells when it works again', () =>
    Effect.gen(function* () {
      const { stale, problem, builds, reports, look, minutes } = yield* world
      yield* Ref.set(problem, 'exited with 1')
      yield* look
      yield* minutes(60)
      assert.deepStrictEqual([yield* builds, yield* reports], [['b'], ['failed']])
      yield* Ref.set(problem, null)
      yield* Ref.set(stale, staleAt('c'))
      yield* minutes(6)
      assert.deepStrictEqual(
        [yield* builds, yield* reports],
        [
          ['b', 'c'],
          ['failed', 'recovered'],
        ],
      )
    }),
  )

  it('has room only without memory pressure, with a free slot and nobody in line', () => {
    const machine = { cores: 10, pressure: false, outcome: 'normal', limit: 2 }
    assert.isTrue(CommandBundle.hasRoom({ machine, slots: [1], waiting: [] }))
    assert.isFalse(CommandBundle.hasRoom({ machine: { ...machine, pressure: true, limit: 1 }, slots: [], waiting: [] }))
    assert.isFalse(CommandBundle.hasRoom({ machine, slots: [1, 2], waiting: [] }))
    assert.isFalse(CommandBundle.hasRoom({ machine, slots: [], waiting: [1] }))
  })
})
