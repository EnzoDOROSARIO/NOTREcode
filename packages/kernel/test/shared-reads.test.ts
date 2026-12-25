import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Tracer } from 'effect'
import { makeSharedReads } from '../src/shared-reads.ts'

/** A value whose reads wait to be let through, counting them; `value` is what a writer last wrote. */
const source = Effect.gen(function* () {
  const shared = yield* makeSharedReads<number, string>()
  const state = { value: 0, reads: 0 }
  const gate = yield* Deferred.make<void>()
  const started = yield* Deferred.make<void>()
  const load = Effect.gen(function* () {
    state.reads += 1
    const seen = state.value
    yield* Deferred.succeed(started, undefined)
    yield* Deferred.await(gate)

    return seen
  })

  return { state, gate, started, load, shared }
})

describe('reads that arrive together', () => {
  it.effect('cost two reads, and nobody is answered by a read older than its question', () =>
    Effect.gen(function* () {
      const { state, gate, started, load, shared } = yield* source
      const first = yield* Effect.forkChild(shared.same('a', load))
      yield* Deferred.await(started)
      state.value = 1
      const later = yield* Effect.forEach(Array.from({ length: 20 }), () => Effect.forkChild(shared.same('a', load), { startImmediately: true }))
      yield* Deferred.succeed(gate, undefined)

      assert.strictEqual(yield* Fiber.join(first), 0)
      assert.deepStrictEqual(new Set(yield* Effect.forEach(later, Fiber.join)), new Set([1]))
      assert.strictEqual(state.reads, 2)

      state.value = 2
      assert.strictEqual(yield* shared.same('a', load), 2, 'nothing is kept for the next caller')
      assert.strictEqual(state.reads, 3)
    }),
  )

  it.effect('of another key do not wait for each other', () =>
    Effect.gen(function* () {
      const { gate, started, load, shared } = yield* source
      const held = yield* Effect.forkChild(shared.same('a', load))
      yield* Deferred.await(started)
      assert.strictEqual(yield* shared.same('b', Effect.succeed(7)), 7)
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(held)
    }),
  )

  it.effect('fail together when the shared read fails, and the next caller starts afresh', () =>
    Effect.gen(function* () {
      const { state, gate, started, load, shared } = yield* source
      const failing = Effect.flatMap(load, seen => (state.reads === 2 ? Effect.fail('gone') : Effect.succeed(seen)))
      const first = yield* Effect.forkChild(shared.same('a', failing))
      yield* Deferred.await(started)
      const waiting = yield* Effect.forEach(Array.from({ length: 3 }), () =>
        Effect.forkChild(Effect.flip(shared.same('a', failing)), { startImmediately: true }),
      )
      yield* Deferred.succeed(gate, undefined)
      assert.strictEqual(yield* Fiber.join(first), 0)
      assert.deepStrictEqual(yield* Effect.forEach(waiting, Fiber.join), ['gone', 'gone', 'gone'])
      assert.strictEqual(yield* shared.same('a', failing), 0)
      assert.strictEqual(state.reads, 3)
    }),
  )

  // Most of a slow `workspaces.changes` was in no recorded step: the read it waited for sits in another caller's trace.
  it.effect('leave a named step in the trace of a caller that waits, and none in that of one that does not', () =>
    Effect.gen(function* () {
      const { gate, started, load, shared } = yield* source
      const opened: Array<string> = []
      const tracer = Tracer.make({
        span: options => {
          opened.push(options.name)
          return new Tracer.NativeSpan(options)
        },
      })
      const read = Effect.withTracer(shared.read({ key: 'a', alone: load, shared: load, answer: Effect.succeed, waitSpan: 'folder wait' }), tracer)
      const first = yield* Effect.forkChild(read)
      yield* Deferred.await(started)
      assert.deepStrictEqual(opened, [])
      const later = yield* Effect.forEach(Array.from({ length: 2 }), () => Effect.forkChild(read, { startImmediately: true }))
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(first)
      yield* Effect.forEach(later, Fiber.join)
      assert.include(opened, 'folder wait')
    }),
  )
})
