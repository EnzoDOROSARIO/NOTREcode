// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Queue, Stream } from 'effect'
import { watchInView } from '../src/in-view.ts'

const frame = Effect.callback<void>(resume => {
  requestAnimationFrame(() => resume(Effect.void))
})

/** A read measures every target of the rail, so the page may ask for one only when something it measures can have moved. */
describe('watchInView', () => {
  it.effect('reads again when the transcript changes, and not when another part of the page does', () =>
    Effect.gen(function* () {
      document.body.innerHTML = '<ul id="threads"></ul><section><div id="scroll"><p id="m1"></p></div><nav id="rail"><i data-mark="m1"></i></nav></section>'
      const at = (id: string) => document.getElementById(id) ?? document.body
      const reads = yield* Queue.unbounded<number>()
      yield* watchInView(at('rail'), {
        scroller: () => at('scroll'),
        marks: '[data-mark]',
        targetOf: mark => document.getElementById(mark.dataset['mark'] ?? ''),
        idOf: mark => mark.dataset['mark'] ?? '',
        line: () => {
          Queue.offerUnsafe(reads, 1)
          return 0
        },
      }).pipe(Stream.runDrain, Effect.forkScoped)
      yield* Queue.take(reads)

      at('threads').append(document.createElement('li'))
      yield* frame
      yield* frame
      assert.strictEqual(yield* Queue.size(reads), 0)

      at('scroll').append(document.createElement('p'))
      yield* Queue.take(reads)
      at('rail').append(document.createElement('i'))
      yield* Queue.take(reads)
    }),
  )
})
