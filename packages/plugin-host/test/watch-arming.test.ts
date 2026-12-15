import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber } from 'effect'
import { born, greet } from './fixtures.ts'
import { expectTag, platform, untilOutcome, workspace } from './workspace.ts'

/**
 * A plugin file that is on disk when the OS watcher arms, or that lands while it arms, fires no event: `fs.watch` gives
 * no ready signal and the installation is asynchronous. The host therefore reads the source once when the watcher
 * reports ready (`onReady`), so one save is always enough and a dropped-in file needs no second write.
 */
describe('the plugin watcher arming', () => {
  it.live('a file already in the source when watching starts is loaded, without a second save', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      // Written before `watch` runs at all: no event can ever fire for it, so only the arm-time read can load it.
      yield* ws.write('installation', 'greeter.plugin.ts', { greeting: 'hi' })
      const { kernel, host } = yield* ws.boot()
      const outcomes = yield* host.subscribe
      const watcher = yield* Effect.forkChild(host.watch)

      yield* expectTag(yield* untilOutcome(Effect.void, outcomes), 'Reloaded')
      assert.strictEqual(yield* kernel.invoke(greet, { name: 'ada' }), 'hi ada', 'the file on disk serves')

      // The watch still reports what lands after it armed: the reconcile is one read, not a replacement for events.
      yield* ws.write('installation', 'born.plugin.ts', { id: 'born', born: true })
      const added = yield* expectTag(yield* untilOutcome(Effect.void, outcomes), 'Reloaded')
      assert.deepStrictEqual(added.changes.added, ['born'])
      assert.isNumber(yield* kernel.invoke(born, {}))

      yield* Fiber.interrupt(watcher)
    }).pipe(Effect.provide(platform)),
  )
})
