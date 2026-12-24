import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Queue, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { type ReadingPlace, ReloadScroll, reloadReadingTtlMs, tellPlaces } from '../src/ui/reload-scroll.ts'

const place = { top: -500, messageId: 'm7', offset: -12 }

describe('a thread reading place saved before a page reload', () => {
  it('keeps a thread scrolled away from its newest message, and saves nothing at the bottom', () => {
    const saved = ReloadScroll.saved({ threadId: 't1', place, savedAt: 1000 })
    assert.deepStrictEqual(saved, { threadId: 't1', place, savedAt: 1000 })
    assert.isNull(ReloadScroll.saved({ threadId: 't1', place: { ...place, top: 0 }, savedAt: 1000 }), 'at the newest message: stay pinned')
    assert.isNull(ReloadScroll.saved({ threadId: 't1', place: { ...place, top: -20 }, savedAt: 1000 }), 'inside the follow slack: stay pinned')
    assert.isNull(ReloadScroll.saved({ threadId: '', place, savedAt: 1000 }), 'no thread yet')
  })
  it('restores only the same thread fresh enough after the reload', () => {
    const saved = { threadId: 't1', place, savedAt: 1000 }
    assert.deepStrictEqual(ReloadScroll.restored({ saved, threadId: 't1', now: 1000 + reloadReadingTtlMs - 1 }), place)
    assert.isNull(ReloadScroll.restored({ saved, threadId: 't1', now: 1000 + reloadReadingTtlMs }), 'expired at 60 s')
    assert.isNull(ReloadScroll.restored({ saved, threadId: 't2', now: 2000 }), 'another thread')
    assert.isNull(ReloadScroll.restored({ saved: null, threadId: 't1', now: 2000 }), 'nothing saved')
    assert.isNull(ReloadScroll.restored({ saved: { ...saved, savedAt: 3000 }, threadId: 't1', now: 2000 }), 'a save stamped after now is stale')
  })
})

describe('what a thread panel hears of a scroll', () => {
  it.effect('hears a long scroll twice: as it leaves the newest message, and where it rests', () =>
    Effect.gen(function* () {
      const places = yield* Queue.unbounded<ReadingPlace>()
      const told: Array<number> = []
      const reading = yield* Stream.fromQueue(places).pipe(
        tellPlaces,
        Stream.runForEach(heard => Effect.sync(() => told.push(heard.top))),
        Effect.forkChild,
      )
      const scrollTo = (top: number) => Queue.offer(places, { ...place, top }).pipe(Effect.andThen(TestClock.adjust('16 millis')))

      yield* scrollTo(0)
      for (let frame = 1; frame <= 120; frame++) yield* scrollTo(frame * -100)
      assert.deepStrictEqual(told, [0, -100], 'no word on the frames in between')
      yield* TestClock.adjust('150 millis')
      assert.deepStrictEqual(told, [0, -100, -12_000])

      yield* scrollTo(-6000)
      yield* scrollTo(0)
      assert.deepStrictEqual(told, [0, -100, -12_000, 0], 'back at the newest message: at once')
      yield* Fiber.interrupt(reading)
    }),
  )
})
