import { assert, describe, it } from '@effect/vitest'
import { pushSettingsSection } from '@maocode/inbox/ui-metadata'
import { createRegistry } from '@maocode/docklayout/ui/body'
import { SettingsSectionsPart } from '../src/web/shell/settings-sections-part.ts'
import type { ShellBodyRequirements } from '../src/web/shell/shell-layout.ts'

const index = { plugins: [], modified: [] }

const contributed = (enabled: ReadonlyArray<string> | undefined) => {
  const registry = createRegistry<ShellBodyRequirements>()
  // What `registerContributions` registers for a `SettingsSection` entry: the section without its tag and source.
  registry.registerSettingsSection({
    plugin: pushSettingsSection.plugin,
    id: pushSettingsSection.id,
    title: pushSettingsSection.title,
    group: pushSettingsSection.group,
    icon: pushSettingsSection.icon,
    keywords: pushSettingsSection.keywords,
  })
  return SettingsSectionsPart.sections(registry, index, enabled).filter(entry => entry.value.startsWith('plugin:'))
}

describe('Settings lists what plugins registered', () => {
  it('lists a nested plugin’s section that plugins.list does not name, as Settings › Notifications from web-push', () => {
    assert.deepStrictEqual(
      contributed(['inbox', 'webmcp']).map(entry => [entry.value, entry.label, entry.group]),
      [['plugin:web-push.settings', 'Notifications', 'plugins']],
    )
  })
})

describe('Settings › Setup', () => {
  it('lists Setup under General, beside General and Plugins, so the first run is reachable again', () => {
    const sections = SettingsSectionsPart.sections(createRegistry<ShellBodyRequirements>(), index, undefined)
    const setup = sections.find(entry => entry.value === 'setup')
    assert.deepStrictEqual([setup?.label, setup?.group, setup?.category], ['Setup', 'harness', 'general'])
  })
})
