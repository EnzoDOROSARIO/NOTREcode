// @vitest-environment happy-dom
import { assert, afterEach, describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { Effect } from 'effect'
import { LoadHistory, LoadTriggers, TriggersMessage, TriggersNoDeps } from '../src/ui/triggers.ts'

/**
 * Settings › Triggers owns the open history in the address bar as `p.triggers.trigger` (`PluginUrl`): a link, a reload
 * and Back open that trigger's history again.
 */

/** The page's search, as the address bar holds it after the view answered. */
const search = () => globalThis.location.search

afterEach(() => {
  globalThis.history.replaceState(null, '', '/')
})

describe('Settings › Triggers writes the open history to the URL', () => {
  it.effect('the trigger whose history is open, and Back closing it', () =>
    Effect.gen(function* () {
      const panel = yield* Story.make(TriggersNoDeps, {})
      panel.resolve(LoadTriggers, TriggersMessage.Loaded({ triggers: [] }))
      panel.send(TriggersMessage.ClickedHistory({ id: 't-wait' })).expectExact(LoadHistory.make({ id: 't-wait' }))
      assert.include(search(), 'p.triggers.trigger=t-wait')
      panel.resolve(LoadHistory, TriggersMessage.LoadedHistory({ id: 't-wait', fires: [] }))
      // The same row again closes it, and the address bar names no trigger.
      panel.send(TriggersMessage.ClickedHistory({ id: 't-wait' }))
      assert.isFalse(search().includes('p.triggers.trigger='))

      // Back: the address bar names the trigger it named before, and that history is read again.
      panel.send(TriggersMessage.OpenedByUrl({ id: 't-nightly' })).expectExact(LoadHistory.make({ id: 't-nightly' }))
      panel.resolve(LoadHistory, TriggersMessage.LoadedHistory({ id: 't-nightly', fires: [] }))
      panel.send(TriggersMessage.OpenedByUrl({ id: '' }))
      assert.strictEqual(panel.model.open, '')

      // A reload boots on the trigger the URL names, and reads its history with the list.
      globalThis.history.replaceState(null, '', '/?p.triggers.trigger=t-wait')
      const reloaded = yield* Story.make(TriggersNoDeps, {})
      reloaded.resolve(LoadTriggers, TriggersMessage.Loaded({ triggers: [] })).expectExact(LoadHistory.make({ id: 't-wait' }))
      reloaded.resolve(LoadHistory, TriggersMessage.LoadedHistory({ id: 't-wait', fires: [] }))
      assert.strictEqual(reloaded.model.open, 't-wait')
    }),
  )
})
