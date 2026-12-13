import { assert, describe, it } from '@effect/vitest'
import { EventBus, EventBuses } from '@notrecode/events-bus'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { runsPlugin } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Layer, Stream } from 'effect'
import { inboxWatch } from '../src/contracts.ts'
import { inboxPlugin } from '../src/index.ts'
import { alice, aliceRef, bob, bobRef, database, notify } from './harness.ts'

/** Three events per topic: a watcher reading after more changes than that lags. */
const tinyBus = Layer.effect(EventBus, EventBuses.inProcess({ capacity: 3 }))

describe('slow inbox watcher', () => {
  it.live('lags past the bus capacity and gets a fresh snapshot holding every row', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([threadsPlugin, runsPlugin(), inboxPlugin])
      const pull = yield* Stream.toPull(kernel.stream(inboxWatch, { status: 'all' }).pipe(Stream.provideService(CurrentInvocation, alice)))
      assert.deepStrictEqual(
        (yield* pull).map(event => event._tag),
        ['Snapshot'],
      )
      const titles = Array.from({ length: 40 }, (_, n) => `n${n + 1}`)
      yield* Effect.forEach(titles, title => notify(kernel, { participant: aliceRef, title, body: 'b' }), { discard: true })
      // Bob's rows fill the bus after Alice's: the events it keeps are none of hers.
      yield* Effect.forEach(titles, title => notify(kernel, { participant: bobRef, title, body: 'b' }, bob), { discard: true })
      const rows = new Map<string, string>()
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- applies the events in order until the view is complete
      while (rows.size < titles.length) {
        for (const event of yield* pull) {
          if (event._tag === 'Snapshot') {
            rows.clear()
            for (const item of event.items) rows.set(item.id, item.title)
          }
          if (event._tag === 'Upserted') rows.set(event.item.id, event.item.title)
        }
      }
      assert.deepStrictEqual([...rows.values()].sort(), [...titles].sort())
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(database, tinyBus))),
  )
})
