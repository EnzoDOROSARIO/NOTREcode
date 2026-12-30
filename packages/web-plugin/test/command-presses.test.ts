import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Stream } from 'effect'
import { commandPresses } from '../src/command-presses.ts'

/** The press identity of a page command, and the page's channel of the presses under way. */
describe('command presses', () => {
  it('names a press by its command without page. and its own input', () => {
    assert.strictEqual(commandPresses.of('page.terminal.run', { thread: 't1', text: 'ls' }), JSON.stringify(['terminal.run', { thread: 't1', text: 'ls' }]))
    assert.strictEqual(commandPresses.of('terminal.run', { text: 'ls' }), JSON.stringify(['terminal.run', { text: 'ls' }]))
    assert.strictEqual(commandPresses.of('page.terminal.run', { text: 'ls' }), commandPresses.of('page.terminal.run', { text: 'ls' }))
    assert.notStrictEqual(commandPresses.of('page.terminal.run', { text: 'ls' }), commandPresses.of('page.terminal.run', { text: 'ls ' }))
    assert.notStrictEqual(commandPresses.of('page.terminal.run', { text: 'ls' }), commandPresses.of('page.terminal.runnew', { text: 'ls' }))
  })

  it.effect('publishes the current set on subscribe, then each distinct set', () =>
    Effect.gen(function* () {
      commandPresses.publish(new Set())
      const ready = yield* Deferred.make<void>()
      const reader = yield* commandPresses.changes.pipe(
        Stream.tap(() => Deferred.succeed(ready, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      )
      yield* Deferred.await(ready)
      // The same presses in a new Set: no second publication.
      commandPresses.publish(new Set(['p1']))
      commandPresses.publish(new Set(['p1']))
      commandPresses.publish(new Set(['p1', 'p2']))
      const heard = yield* Fiber.join(reader)
      assert.deepStrictEqual(
        [...heard].map(set => [...set]),
        [[], ['p1']],
      )
      commandPresses.publish(new Set())
    }),
  )

  it.effect('keeps the current set for a reader that starts late', () =>
    Effect.gen(function* () {
      commandPresses.publish(new Set(['p2']))
      assert.deepStrictEqual([...commandPresses.current()], ['p2'])
      const ready = yield* Deferred.make<void>()
      const reader = yield* commandPresses.changes.pipe(
        Stream.tap(() => Deferred.succeed(ready, undefined)),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild,
      )
      yield* Deferred.await(ready)
      const heard = yield* Fiber.join(reader)
      assert.deepStrictEqual(
        [...heard].map(set => [...set]),
        [['p2']],
      )
      commandPresses.publish(new Set())
    }),
  )
})
