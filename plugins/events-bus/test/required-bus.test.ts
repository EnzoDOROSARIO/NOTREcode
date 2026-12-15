import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Queue, Schema, Stream } from 'effect'
import { EventBus, EventBuses, EventTopic } from '../src/index.ts'

/**
 * The bus belongs to the runtime, not to a plugin: every setup yields `EventBus` from the context it is built in, so a
 * publisher and a subscriber built by one kernel share one feed. A plugin that resolved a bus of its own held a feed
 * nobody else had, and every delivery published into it reached no watcher.
 */

const Notice = Schema.Struct({ text: Schema.String })
const noticeTopic = EventTopic.make({ name: 'test.notices', schema: Notice })

const publish = defineOperation({
  id: 'fixture.publish',
  kind: 'mutation',
  description: 'Publishes one notice on the fixture topic.',
  input: Notice,
  output: Schema.Void,
  error: Schema.Never,
})

const watch = defineOperation({
  id: 'fixture.watch',
  kind: 'subscription',
  description: 'Delivers every notice published after it subscribed.',
  input: Schema.Struct({}),
  output: Notice,
  error: Schema.Never,
  fanout: true,
})

/** A publisher-only plugin: it yields the bus instead of keeping a feed of its own. */
const publisher = () =>
  definePlugin({
    id: 'fixture-publisher',
    version: '1.0.0',
    operations: [publish],
    setup: Effect.gen(function* () {
      const bus = yield* EventBus

      return [contribute(publish).impl({ name: 'bus', run: input => bus.publish(noticeTopic, input) })]
    }),
  })

/**
 * A subscriber-only plugin, built by the same kernel: only the provided bus makes these two one feed. `opened` fires
 * once it subscribed, so the test publishes after the feed exists instead of racing it.
 */
const subscriber = (opened: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'fixture-subscriber',
    version: '1.0.0',
    operations: [watch],
    setup: Effect.gen(function* () {
      const bus = yield* EventBus

      return [
        contribute(watch).impl({
          name: 'bus',
          run: () =>
            Stream.unwrap(
              Effect.gen(function* () {
                const deliveries = yield* bus.subscribe(noticeTopic)
                yield* Deferred.succeed(opened, undefined)

                return deliveries.pipe(
                  Stream.filter(delivery => delivery._tag === 'Event'),
                  Stream.map(delivery => delivery.value),
                )
              }),
            ),
        }),
      ]
    }),
  })

/**
 * The seam that is gone: a setup cannot resolve a bus of its own, so the only feed it can have is the `EventBus` its
 * kernel provides — in production the profile's `layerFromSettings`, built once per runtime.
 */
// @ts-expect-error `EventBuses.resolve` is gone: a plugin cannot invent a bus.
const inventedBus = EventBuses.resolve

describe('EventBus is a required service', () => {
  it.live('a publisher and a subscriber built by one kernel share the bus it provides', () =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>()
      const kernel = yield* makeKernel([publisher(), subscriber(opened)])
      const notices = yield* Queue.unbounded<{ readonly text: string }>()
      yield* kernel.stream(watch, {}).pipe(
        Stream.runForEach(notice => Queue.offer(notices, notice)),
        Effect.forkScoped,
      )
      yield* Deferred.await(opened)
      yield* kernel.invoke(publish, { text: 'hello' })
      assert.deepStrictEqual(yield* Queue.take(notices), { text: 'hello' })
    }).pipe(Effect.provide(EventBuses.layerInProcess())),
  )

  it.live('nothing outside the runtime context hands a setup a bus', () =>
    Effect.sync(() => {
      assert.isUndefined(inventedBus)
    }),
  )
})
