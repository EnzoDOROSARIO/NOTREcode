import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Stream } from 'effect'
import { makeShellChannel, type ShellChannel, type ShellSnapshot } from '../src/web/effect-ui/shell-channel.ts'

/** Two snapshots, the first one resolving `ready`: the test publishes only to a listener, never on a sleep. */
const readTwo = (channel: ShellChannel, ready: Deferred.Deferred<void>) =>
  channel.changes.pipe(
    Stream.tap(() => Deferred.succeed(ready, undefined)),
    Stream.take(2),
    Stream.runCollect,
    Effect.forkChild,
  )

const snapshot = (activeThreadId: string, openThreadIds: ReadonlyArray<string>): ShellSnapshot => ({ activeThreadId, openThreadIds })

describe('the shell channel', () => {
  it.effect('publishes the current snapshot on subscribe, then each distinct one', () =>
    Effect.gen(function* () {
      const channel = makeShellChannel()
      channel.publish(snapshot('t1', ['t1']))
      const ready = yield* Deferred.make<void>()
      const reader = yield* readTwo(channel, ready)
      yield* Deferred.await(ready)
      // The same facts again: no second snapshot, which keeps a shell redraw from re-rendering every island.
      channel.publish(snapshot('t1', ['t1']))
      channel.publish(snapshot('t2', ['t1', 't2']))
      assert.deepStrictEqual(yield* Fiber.join(reader), [snapshot('t1', ['t1']), snapshot('t2', ['t1', 't2'])])
    }),
  )

  it.effect('publishes a different set of open threads for the same active one', () =>
    Effect.gen(function* () {
      const channel = makeShellChannel()
      channel.publish(snapshot('t1', ['t1']))
      const ready = yield* Deferred.make<void>()
      const reader = yield* readTwo(channel, ready)
      yield* Deferred.await(ready)
      channel.publish(snapshot('t1', ['t1', 't2']))
      assert.deepStrictEqual(channel.current(), snapshot('t1', ['t1', 't2']))
      assert.strictEqual((yield* Fiber.join(reader)).length, 2)
    }),
  )

  it.effect('reads the current snapshot without subscribing', () => {
    const channel = makeShellChannel(snapshot('seeded', []))
    assert.deepStrictEqual(channel.current(), snapshot('seeded', []))
    return Effect.void
  })
})
