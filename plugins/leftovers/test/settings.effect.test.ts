import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { IslandEvents } from '@notrecode/web-plugin'
import { leftoversSettingsSection } from '../src/ui-metadata.ts'
import { LeftoversSettings } from '../src/ui/settings.ts'

/**
 * Settings › Leftovers after round 84: only the settings live here. The plugin's own config form is drawn under this
 * island by the Settings shell, and the island adds one way out — pressing it opens the `leftovers` panel kind, which is
 * where the list, the grouping and the actions are (owner: "the leftover settings should be dedicated to settings").
 */
describe('Settings › Leftovers', () => {
  it('contributes a section that points at the panel, and no list of its own', () => {
    assert.deepStrictEqual(leftoversSettingsSection, {
      _tag: 'SettingsSection',
      plugin: 'leftovers',
      id: 'leftovers.settings',
      title: 'Leftovers',
      group: 'plugins',
      category: 'data',
      keywords: 'cleanup worktrees processes grace period auto-scan',
      description: 'Grace period, the kinds to list, and auto-scan.',
      icon: 'trash',
      source: { _tag: 'Island', module: '@notrecode/leftovers/ui/settings' },
    })
  })

  it.effect('scene: the section offers one way out, and it opens the Leftovers panel', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LeftoversSettings, {})
      s.expect(Locator.attr('data-leftovers-settings', 'section'))
        .toExist()
        .expect(Locator.attr('data-leftover', 'none'))
        .toHaveCount(0)
        .click(Locator.attr('data-leftovers-action', 'open-panel'))
        .emitted(IslandEvents.OpenPanel({ kind: 'leftovers', params: {} }))
        .expect(Locator.attr('data-leftovers-opened', ''))
        .toExist()
    }),
  )
})
