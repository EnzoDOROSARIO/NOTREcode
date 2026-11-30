import { assert, describe, it } from '@effect/vitest'
import { leftoversSettingsSection } from '../src/exposures.ts'

/**
 * Settings › Leftovers (`plugins/leftovers/ui/leftovers.js` today): what the installation no longer needs, grouped by the
 * owner that started it, with Remove on the rows whose record proves the removal, after a confirm.
 */

describe('Settings › Leftovers', () => {
  it('contributes its section as an Effect UI island from its own ui-metadata, not a page module', () => {
    assert.deepStrictEqual(leftoversSettingsSection, {
      _tag: 'SlotItem',
      plugin: 'leftovers',
      slot: 'settings.sections',
      id: 'leftovers.settings',
      title: 'Leftovers',
      icon: 'trash',
      source: { _tag: 'Island', module: '@maocode/leftovers/ui/leftovers' },
    })
  })
})
