// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { HistoryEntry } from '@notrecode/plugin-host/contracts'
import { Effect } from 'effect'
import { LoadHistory, PluginsEvents, PluginsMessage, PluginsNoDeps, RevertEntry } from '../src/web/views/plugins-component.ts'

const install = HtmlLocator.role('button', { name: 'Install a plugin' })
const entry = (id: number, status: HistoryEntry['status'], reason?: string): HistoryEntry => {
  const base: HistoryEntry = { id, at: id, manifest: `manifest-${id}`, files: {}, status }
  if (reason === undefined) return base
  return { ...base, reason }
}
const reverted = { _tag: 'Reverted', entry: 2, generation: 2, reason: 'the import failed', plugins: ['inbox'] } as const

describe('Plugins on Effect UI', () => {
  it.effect('scene: with no version loaded it offers Install a plugin, which the shell opens the manager with', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginsNoDeps, {})
      s.resolve(LoadHistory, PluginsMessage.LoadedHistory({ entries: [] }))
        .expect(Locator.text('No plugin versions loaded from the home plugin directory.'))
        .toExist()
        .click(install)
        .emitted(PluginsEvents.RequestedInstall())
    }),
  )

  it.effect('scene: a failed read shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginsNoDeps, {})
      s.resolve(LoadHistory, PluginsMessage.Failed({ message: 'Disconnected: retry' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Disconnected: retry')
    }),
  )

  it.effect('scene: a version row names its status, a rejected reason, and Revert asks for that version', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginsNoDeps, {})
      s.resolve(LoadHistory, PluginsMessage.LoadedHistory({ entries: [entry(1, 'active'), entry(2, 'rejected', 'its import failed')] }))
        .expect(Locator.attr('data-status', 'rejected'))
        .toHaveText('rejected')
        .expect(Locator.text('its import failed'))
        .toExist()
        .expect(Locator.attr('id', 'revert-1'))
        .toHaveAttribute('disabled')
        .click(Locator.attr('id', 'revert-2'))
        .expectExact(RevertEntry.make({ to: 2, restoreFiles: false }))
        .resolve(RevertEntry, PluginsMessage.Reverted({ outcome: reverted }))
        .resolve(LoadHistory, PluginsMessage.LoadedHistory({ entries: [entry(2, 'active')] }))
        .expect(Locator.text('Serving version 2: the import failed'))
        .toExist()
        .expect(Locator.attr('data-status', 'active'))
        .toHaveText('active')
        .expect(install)
        .toBeAbsent()
    }),
  )

  it.effect('story: restore-files rides with the revert, and a new generation updates the facts', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PluginsNoDeps, {})
      assert.deepStrictEqual(s.subscriptions, ['outcomes', 'generations'])
      s.resolve(LoadHistory, PluginsMessage.LoadedHistory({ entries: [entry(1, 'good')] }))
        .send(PluginsMessage.ToggleRestoreFiles())
        .send(PluginsMessage.ClickedRevert({ to: 1 }))
        .expectExact(RevertEntry.make({ to: 1, restoreFiles: true }))
        .resolve(RevertEntry, PluginsMessage.Reverted({ outcome: reverted }))
        .resolve(LoadHistory, PluginsMessage.LoadedHistory({ entries: [entry(1, 'active')] }))
        .subscription('generations', PluginsMessage.ReceivedGeneration({ generation: 2, changed: ['inbox'] }))
      assert.strictEqual(s.model.generation, 2)
      assert.deepStrictEqual(s.model.changed, ['inbox'])
      assert.strictEqual(s.model.restoreFiles, true)
    }),
  )
})
