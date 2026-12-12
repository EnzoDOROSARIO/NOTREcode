import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { LoadPortals, LoadProcesses, Portals, PortalsMessage, PortalsNoDeps } from '../src/ui/portals.ts'
import { portalsPanel } from '../src/ui-metadata.ts'

/**
 * Portals is the portals plugin's own panel kind (audit finding 3): one per thread, read from the panel's `threadId`, contributed
 * from its `./ui/portals` island under the id layouts and links already name, so the page carries none of it.
 */

describe('Portals is the portals plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(portalsPanel, { plugin: 'portals', id: 'portals', multiple: true })
    assert.deepStrictEqual(portalsPanel.params, ['threadId'])
    assert.deepStrictEqual(portalsPanel.source, { _tag: 'Island', module: '@notrecode/portals/ui/portals' })
    assert.strictEqual(Island.component, Portals)
  })

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(PortalsNoDeps, {})
      const second = yield* HtmlScene.make(PortalsNoDeps, {})
      first
        .resolve(LoadPortals, PortalsMessage.Failed({ message: 'boom' }))
        .resolve(LoadProcesses, PortalsMessage.LoadedProcesses({ processes: [], error: '' }))
      second
        .resolve(LoadPortals, PortalsMessage.Loaded({ threadId: 't2', portals: [], now: 0 }))
        .resolve(LoadProcesses, PortalsMessage.LoadedProcesses({ processes: [], error: '' }))
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
