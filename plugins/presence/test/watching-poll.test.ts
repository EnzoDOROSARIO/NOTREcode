// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { Deferred, Effect, Layer, Option, Queue, type Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'

/**
 * The watching chip's heartbeat on the plugin UI API (`ui/watching.js`): every answer names how long to wait before the
 * next `presence.watch`, and a chip whose tab hid while a watch was in flight must leave again on that late answer and
 * schedule nothing (plans/17 EUI2). The three cases the v1 Foldkit tests asserted with real-time waits, here on
 * `TestClock`: the answer decides the next delay, so a test can jump over it instead of waiting.
 */
const services = Layer.provideMerge(temporaryDatabase('presence-poll.db'), NodeServices.layer)

const watching = { slot: 'thread.header.actions', id: 'presence.watching', module: 'ui/watching.js' }

const watcher = (participant: string) => ({
  participant,
  kind: 'human',
  via: 'web',
  session: 's',
  name: null,
  runId: null,
  focus: null,
  source: 'lease',
  since: 0,
  seenAt: 0,
  ageMillis: 0,
  stale: false,
})

/** One answer of `presence.watch`, with the heartbeat the chip schedules next. */
const view = (heartbeatMillis: number) => ({
  thread: 't1',
  watching: 2,
  heartbeatMillis,
  ttlMillis: 30_000,
  joined: false,
  self: { participant: 'alice', session: 'web-x' },
  watchers: ['alice', 'bob'].map(watcher),
})

type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

/** The chip as the page hosts it, its calls going to `invokeById`. */
/**
 * The chip as the page hosts it. Its one profile read per new face (`participants.resolve`, the avatars' colours) is
 * answered here and kept out of what each test counts: these tests are about the heartbeat.
 */
const chipOf = (invokeById: InvokeById) =>
  pluginSlots({
    plugin: 'presence',
    folder: 'plugins/presence',
    modules: [watching],
    fixtures: [],
    invokeById: (operation, input) => (operation === 'participants.resolve' ? Effect.succeed({ profiles: [] }) : invokeById(operation, input)),
  })

/** Makes the page's tab hidden or visible, as the browser does, and says so with `visibilitychange`. */
const setVisibility = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

/** The next call the chip makes, by operation id; `undefined` once the queue is empty. */
const polled = (calls: Queue.Queue<string>) => Queue.poll(calls)

describe('the watching chip’s heartbeat', () => {
  it.effect('watches again after the heartbeat the answer named, and keeps the beat going', () =>
    Effect.gen(function* () {
      const calls = yield* Queue.unbounded<string>()
      const chip = yield* chipOf(operation => Effect.andThen(Queue.offer(calls, operation), Effect.succeed(view(60_000))))
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      yield* appeared(shown, '[data-presence="watching"] button')
      assert.strictEqual(yield* Queue.take(calls), 'presence.watch')

      yield* TestClock.adjust('60 seconds')
      assert.strictEqual(yield* Queue.take(calls), 'presence.watch', 'the second beat waited heartbeatMillis, then watched')

      yield* TestClock.adjust('60 seconds')
      assert.strictEqual(yield* Queue.take(calls), 'presence.watch', 'and the third one too')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )

  it.effect('a watch in flight when the tab hides leaves on its late answer and schedules no next beat', () =>
    Effect.gen(function* () {
      const inFlight = yield* Deferred.make<void>()
      const calls = yield* Queue.unbounded<string>()
      let watches = 0
      const chip = yield* chipOf(operation => {
        const call = Queue.offer(calls, operation).pipe(Effect.asVoid)
        if (operation !== 'presence.watch') return Effect.andThen(call, Effect.succeed(undefined))
        watches += 1
        // The first answer names a short beat so the second watch starts; that one is held until the test hides the tab.
        return watches === 1
          ? Effect.andThen(call, Effect.succeed(view(60_000)))
          : Effect.andThen(call, Effect.andThen(Deferred.await(inFlight), Effect.succeed(view(60_000))))
      })
      const shown = yield* chip.mount(watching, { threadId: 't1' })
      yield* appeared(shown, '[data-presence="watching"] button')
      yield* Effect.addFinalizer(() => Effect.sync(() => Reflect.deleteProperty(document, 'visibilityState')))

      assert.strictEqual(yield* Queue.take(calls), 'presence.watch')
      yield* TestClock.adjust('60 seconds')
      assert.strictEqual(yield* Queue.take(calls), 'presence.watch', 'the second watch is in flight')
      assert.strictEqual(watches, 2)

      setVisibility('hidden')
      assert.strictEqual(yield* Queue.take(calls), 'presence.leave', 'hiding the tab left at once')

      // The watch that was in flight answers now: the chip already left, so it leaves again and schedules nothing.
      yield* Deferred.succeed(inFlight, undefined)
      yield* TestClock.adjust('60 seconds')
      yield* Effect.yieldNow
      const late = yield* polled(calls)
      assert.isTrue(Option.isSome(late), 'the late answer left again')
      assert.strictEqual(Option.getOrThrow(late), 'presence.leave')
      // Every beat the chip would have scheduled is 60 s away, so this adjust would have fired it.
      assert.isTrue(Option.isNone(yield* polled(calls)), 'no further watch was scheduled')
      assert.strictEqual(watches, 2)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
