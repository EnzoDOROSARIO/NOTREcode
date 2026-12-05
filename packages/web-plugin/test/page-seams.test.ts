import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Schema, Stream } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { KernelClient } from '../src/client.ts'
import { folderPicker } from '../src/folder-picker.ts'
import { IslandEvents } from '../src/island.ts'
import { pageSlots, pageTurns } from '../src/page-sources.ts'
import { registryVersions } from '../src/slot-items.ts'

/**
 * What a plugin's view reads from the page it is drawn in without importing the shell: the turns a thread list follows,
 * the slot items a view draws inside itself, a folder picker another view opens, and a row dragged out of a plugin's
 * list. The shell names each source once at boot (`apps/web/src/web/shell/page-registry.ts`).
 */
describe('the page seams a plugin view reads', () => {
  it.effect('turns: a view reads the steps the shell provides', () =>
    Effect.gen(function* () {
      pageTurns.provide(() => Stream.make({ threadId: 't1', state: 'running', refresh: true }, { threadId: 't1', state: null, refresh: true }))
      const kernel = yield* SceneKernel.make({ scene: 'turns', fixtures: [] })
      const steps = yield* Stream.runCollect(pageTurns.steps).pipe(Effect.provideService(KernelClient, KernelClient.of(kernel.client)))
      assert.deepStrictEqual(steps, [
        { threadId: 't1', state: 'running', refresh: true },
        { threadId: 't1', state: null, refresh: true },
      ])
    }),
  )

  it.effect('slots: a view reads the provided registry’s items and redraws on its versions', () =>
    Effect.gen(function* () {
      const listeners = new Set<() => void>()
      let version = 4
      pageSlots.provide({
        ordered: slot => (slot === 'thread.row.badges' ? [{ id: 'inbox:unread' }] : []),
        load: () => Promise.resolve(undefined),
        version: () => version,
        subscribe: listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      })
      assert.deepStrictEqual(pageSlots.ordered('thread.row.badges', {}), [{ id: 'inbox:unread' }])
      assert.strictEqual(pageSlots.version(), 4)
      const read = yield* registryVersions.pipe(Stream.take(1), Stream.runCollect, Effect.forkChild({ startImmediately: true }))
      version = 5
      for (const listener of listeners) listener()
      assert.deepStrictEqual(yield* Fiber.join(read), [5])
    }),
  )

  it.effect('folder picker: a request reaches the picker listening for it', () =>
    Effect.gen(function* () {
      const read = yield* folderPicker.requests.pipe(Stream.take(1), Stream.runCollect, Effect.forkChild({ startImmediately: true }))
      folderPicker.open('composer-1')
      assert.deepStrictEqual(yield* Fiber.join(read), ['composer-1'])
    }),
  )

  it('drag: a plugin view’s row starts the page’s drag gesture with the panel it opens', () => {
    const event = Schema.decodeUnknownSync(IslandEvents)({
      _tag: 'PressedSource',
      kind: 'thread',
      params: { threadId: 't1' },
      title: 'Alpha',
      x: 10,
      y: 20,
    })
    assert.strictEqual(event._tag, 'PressedSource')
  })
})
