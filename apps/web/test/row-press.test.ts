// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import type { RowKind } from '@maocode/runtime-contracts/ui'
import { Effect, Fiber, Ref, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { longPress } from '../src/web/shell/row-press.ts'

/**
 * A quick tap on a row opened its actions sheet 500 ms later (dogfood 2026-12-05 d-phone #1): the lift came before the
 * press's own release listener existed, so nothing cancelled the timer. A tap stays a tap; only a held finger opens it.
 */
describe('a row long press', () => {
  const threadRow: RowKind = {
    _tag: 'RowKind',
    plugin: 'threads',
    id: 'threads.thread',
    kind: 'thread',
    title: 'Thread',
    attribute: 'data-thread',
    fields: ['thread'],
    rowActions: [],
  }
  const lookup = { kinds: () => [threadRow], editable: () => false }
  const row = () => {
    document.body.innerHTML = '<ul><li data-thread="t1"><span id="row-title">Fix the tests</span></li></ul>'
    return document.getElementById('row-title') ?? document.body
  }
  const touch = (target: Element, type: string) =>
    target.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', bubbles: true, isPrimary: true, clientX: 10, clientY: 10 }))

  const pressed = (lift: (target: Element) => Effect.Effect<void>) =>
    Effect.gen(function* () {
      const target = row()
      const seen = yield* Ref.make<ReadonlyArray<unknown>>([])
      const fiber = yield* longPress(lookup).pipe(
        Stream.runForEach(press => Ref.update(seen, all => [...all, press.row])),
        Effect.forkChild,
      )
      yield* Effect.yieldNow
      touch(target, 'pointerdown')
      yield* lift(target)
      yield* TestClock.adjust('600 millis')
      yield* Fiber.interrupt(fiber)
      return yield* Ref.get(seen)
    })

  it.effect('a lift in the same moment as the touch is a tap, not a long press', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* pressed(target => Effect.sync(() => touch(target, 'pointerup'))), [], 'no sheet after a tap')
    }),
  )

  it.effect('a finger held past 500 ms opens the row', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* pressed(() => Effect.void), [{ kind: 'thread', id: 't1', label: 'Fix the tests' }])
    }),
  )
})
