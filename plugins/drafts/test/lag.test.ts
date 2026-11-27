import { assert, describe, it } from '@effect/vitest'
import { EventBus, EventBuses } from '@maocode/events-bus'
import { CurrentInvocation, makeKernel } from '@maocode/kernel'
import { Effect, Layer, Stream } from 'effect'
import { draftsWatch } from '../src/contracts.ts'
import { makeDraftsPlugin } from '../src/index.ts'
import { alice, bob, clientFrom, createDraft, database, push } from './harness.ts'

/** One event per topic: the second write evicts the first, so a watcher that has not pulled yet lags. */
const tinyBus = Layer.effect(EventBus, EventBuses.inProcess({ capacity: 1 }))

describe('slow draft watcher', () => {
  it.live('lags past the live bus capacity and gets a fresh snapshot instead of silence', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeDraftsPlugin({ maxLogUpdates: 1 })])
      const created = yield* createDraft(kernel, { text: 'v0' })
      const pull = yield* Stream.toPull(kernel.stream(draftsWatch, { draftId: created.draft.id }).pipe(Stream.provideService(CurrentInvocation, alice)))
      assert.deepStrictEqual(
        (yield* pull).map(event => event._tag),
        ['Snapshot'],
      )

      const editor = clientFrom(created.state)
      for (let edit = 1; edit <= 2; edit += 1) {
        editor.append('!')
        yield* push(kernel, created.draft.id, editor)
      }
      // A third write on another draft is the only event the one-slot bus still keeps: the watcher's own deltas are
      // evicted by it, so only a `Lagged` delivery can wake a re-read.
      const other = yield* createDraft(kernel, { text: 'other' })
      const otherEditor = clientFrom(other.state)
      otherEditor.append('?')
      yield* push(kernel, other.draft.id, otherEditor, bob)

      // The pull held at the opened snapshot left its bus cursor at position 0: the retained event names another draft,
      // so the fresh snapshot proves the `Lagged` branch, not a delta that happened to survive.
      const caught = yield* pull
      assert.deepStrictEqual(
        caught.map(event => event._tag),
        ['Snapshot'],
      )
      const [snapshot] = caught
      assert.strictEqual(snapshot?._tag === 'Snapshot' ? snapshot.text : '', 'v0!!')
      assert.strictEqual(snapshot?._tag === 'Snapshot' ? snapshot.seq : -1, 2)
      editor.close()
      otherEditor.close()
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(database, tinyBus))),
  )
})
