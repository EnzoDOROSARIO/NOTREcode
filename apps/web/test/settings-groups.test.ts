import { assert, describe, it } from '@effect/vitest'
import { islands } from '../src/web/effect-ui/islands.ts'
import { SettingsGroups } from '../src/web/settings-groups.ts'

const section = (value: string, label: string) => ({ value, label })

const all = [
  section('general', 'General'),
  section('plugins', 'Plugins'),
  section('usage', 'Usage'),
  section('traces', 'Traces'),
  section('budgets', 'Budgets'),
  section('profile', 'Profile'),
  section('accounts', 'Accounts'),
  section('island:health', 'Health'),
  section('island:backup', 'Backup'),
  section('island:skills', 'Skills'),
  section('island:memory', 'Memory'),
  section('island:instructions', 'Instructions'),
  section('island:models', 'Models'),
  section('island:mcp-servers', 'MCP servers'),
  section('plugin:leftovers.settings', 'Leftovers'),
  section('plugin:secrets.settings', 'Secrets'),
]

describe('Settings sections grouping', () => {
  it('derives the group from what a section is: built-in views, islands, and every plugin contribution under Plugins', () => {
    const groups = SettingsGroups.group(all)
    const titles = groups.map(group => group.title)
    assert.deepStrictEqual(titles, ['General', 'Agents & models', 'Plugins', 'Data', 'Advanced'])
    const grouped = (title: string) => groups.find(group => group.title === title)?.sections.map(entry => entry.value) ?? []
    assert.deepStrictEqual(grouped('General'), ['general'])
    assert.deepStrictEqual(grouped('Agents & models'), [
      'profile',
      'accounts',
      'island:skills',
      'island:memory',
      'island:instructions',
      'island:models',
      'island:mcp-servers',
    ])
    assert.deepStrictEqual(grouped('Plugins'), ['plugins', 'plugin:leftovers.settings', 'plugin:secrets.settings'])
    assert.deepStrictEqual(grouped('Data'), ['usage', 'traces', 'island:backup'])
    assert.deepStrictEqual(grouped('Advanced'), ['budgets', 'island:health'])
  })

  it('never drops a section a future plugin or island adds, and never names a plugin in the grouping', () => {
    const groups = SettingsGroups.group([
      section('general', 'General'),
      section('plugin:brand-new.settings', 'Brand new'),
      section('island:brand-new', 'Brand new island'),
      section('some-future-view', 'Some future view'),
    ])
    const values = groups.flatMap(group => group.sections.map(entry => entry.value))
    assert.deepStrictEqual(values, ['general', 'plugin:brand-new.settings', 'island:brand-new', 'some-future-view'])
    assert.deepStrictEqual(
      groups.find(group => group.title === 'Plugins')?.sections.map(entry => entry.value),
      ['plugin:brand-new.settings'],
    )
    assert.deepStrictEqual(
      groups.find(group => group.title === 'Advanced')?.sections.map(entry => entry.value),
      ['island:brand-new', 'some-future-view'],
    )
  })

  it('omits a group with no section instead of drawing an empty heading', () => {
    const groups = SettingsGroups.group([section('general', 'General'), section('plugin:x.settings', 'X')])
    assert.deepStrictEqual(
      groups.map(group => group.title),
      ['General', 'Plugins'],
    )
  })

  it('filters by label, case-insensitively, keeps the shown section, and drops a group left empty', () => {
    const groups = SettingsGroups.group(all)
    const filtered = SettingsGroups.filter(groups, { query: ' BACK ', selected: 'general' })
    assert.deepStrictEqual(
      filtered.map(group => group.title),
      ['General', 'Data'],
    )
    assert.deepStrictEqual(
      filtered.flatMap(group => group.sections.map(entry => entry.value)),
      ['general', 'island:backup'],
      'the shown section stays listed while the query does not match it',
    )
    assert.deepStrictEqual(SettingsGroups.filter(groups, { query: '', selected: 'profile' }), groups)
  })

  it('never lets two Settings tabs differ only by a trailing s', () => {
    // A tab is picked by reading its label: `Session` and `Sessions` would read as one tab spelled two ways, so the two
    // labels name what each tab is about instead of the noun they share.
    const labels = new Map<string, { id: string; label: string }>()
    for (const entry of islands.filter(island => island.place === 'settings')) {
      const stem = entry.label.toLowerCase().replace(/s$/u, '')
      const taken = labels.get(stem)
      assert.isUndefined(taken, `Settings tabs ${taken?.id} ("${taken?.label}") and ${entry.id} ("${entry.label}") differ only by a trailing s`)
      labels.set(stem, entry)
    }
  })

  it('shows the filter only once the list is longer than the threshold', () => {
    assert.isFalse(SettingsGroups.filterNeeded(8))
    assert.isTrue(SettingsGroups.filterNeeded(9))
  })
})
