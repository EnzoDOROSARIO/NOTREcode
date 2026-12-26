import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { threadsArchive, threadsArchiveHolds, threadsCreate, threadsUnarchive } from '@notrecode/threads/contracts'
import { Effect, Ref } from 'effect'
import { triggersCreate, triggersDisable, triggersEnable, triggersGet } from '../src/index.ts'
import { as, boot, type Recorded, scratch } from './harness.ts'

/** Archiving a thread left its wakes armed: each fired once into a thread that takes no message, and was then gone. */

const setup = Effect.gen(function* () {
  const { db } = yield* scratch
  const kernel = yield* boot({ db, calls: yield* Ref.make<ReadonlyArray<Recorded>>([]) })
  const thread = yield* as(kernel.invoke(threadsCreate, { title: 'waits' }))
  const other = yield* as(kernel.invoke(threadsCreate, { title: 'waits too' }))
  const arm = (name: string, threadId: string) =>
    as(
      kernel.invoke(triggersCreate, {
        name,
        source: { type: 'timer', config: { every: '1 hour' } },
        action: { _tag: 'Wake', threadId },
      }),
    )
  const state = (id: string) => Effect.map(kernel.invoke(triggersGet, { id }), trigger => ({ enabled: trigger.enabled, offBy: trigger.offBy ?? null }))

  return { kernel, thread, other, arm, state }
})

describe('archiving a thread', () => {
  it.effect('turns its wakes off and marks them, and leaves the wakes of other threads and the ones already off', () =>
    Effect.gen(function* () {
      const { kernel, thread, other, arm, state } = yield* setup
      const armed = yield* arm('look again', thread.id)
      const cancelled = yield* arm('cancelled before', thread.id)
      yield* as(kernel.invoke(triggersDisable, { id: cancelled.id }))
      const elsewhere = yield* arm('elsewhere', other.id)

      yield* as(kernel.invoke(threadsArchive, { thread: thread.id }))

      assert.deepStrictEqual(yield* state(armed.id), { enabled: false, offBy: 'archive' })
      assert.deepStrictEqual(yield* state(cancelled.id), { enabled: false, offBy: null })
      assert.deepStrictEqual(yield* state(elsewhere.id), { enabled: true, offBy: null })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps them off until the thread is restored and somebody turns them on', () =>
    Effect.gen(function* () {
      const { kernel, thread, arm, state } = yield* setup
      const armed = yield* arm('look again', thread.id)
      yield* as(kernel.invoke(threadsArchive, { thread: thread.id }))

      const refused = yield* Effect.flip(as(kernel.invoke(triggersEnable, { id: armed.id })))
      assert.strictEqual(refused._tag, 'InvalidTrigger')
      assert.include('hint' in refused ? refused.hint : '', `notre threads unarchive ${thread.id}`)

      yield* as(kernel.invoke(threadsUnarchive, { thread: thread.id }))
      assert.deepStrictEqual(yield* state(armed.id), { enabled: false, offBy: 'archive' })

      yield* as(kernel.invoke(triggersEnable, { id: armed.id }))
      assert.deepStrictEqual(yield* state(armed.id), { enabled: true, offBy: null })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('forgets the mark of a wake somebody cancels for good', () =>
    Effect.gen(function* () {
      const { kernel, thread, arm, state } = yield* setup
      const armed = yield* arm('look again', thread.id)
      yield* as(kernel.invoke(threadsArchive, { thread: thread.id }))
      yield* as(kernel.invoke(triggersDisable, { id: armed.id }))

      assert.deepStrictEqual(yield* state(armed.id), { enabled: false, offBy: null })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('does not happen by itself while a wake is armed', () =>
    Effect.gen(function* () {
      const { kernel, thread, arm } = yield* setup
      const armed = yield* arm('look again', thread.id)
      const holds = Effect.map(kernel.invoke(threadsArchiveHolds, { thread: thread.id }), found => found.holds)

      const [hold, ...others] = yield* holds
      assert.deepStrictEqual(others, [])
      assert.strictEqual(hold?.reason, '"look again" will still wake it')
      assert.include(hold?.hint, `notre triggers disable ${armed.id}`)

      yield* as(kernel.invoke(triggersDisable, { id: armed.id }))
      assert.deepStrictEqual(yield* holds, [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
