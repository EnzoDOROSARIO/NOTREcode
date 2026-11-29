/**
 * Settings' sections as the dialog's vertical list: the fixed group order, what a section is (never a plugin's name,
 * which a plugin picks at runtime), the filter, and when the filter is worth showing. Pure so the grouping is pinned by
 * a unit test without a page.
 */
const settingsGroupOrder = ['General', 'Agents & models', 'Plugins', 'Data', 'Advanced'] as const

type SettingsGroup = (typeof settingsGroupOrder)[number]

/** A section as the list needs it: the value the shell selects, and the words it shares with its panel. */
interface SettingsSection {
  readonly value: string
  readonly label: string
}

interface SettingsSectionGroupOf<Section extends SettingsSection> {
  readonly title: SettingsGroup
  readonly sections: ReadonlyArray<Section>
}

const settingsFilterThreshold = 8

/**
 * The group a section sits in, by what it is: a plugin's own `settings.sections` contribution is always Plugins, the
 * shell's built-in views and registered islands by value, and anything new under Advanced, so a section a future
 * plugin or island adds is never dropped.
 */
const fixedGroups = new Map<string, SettingsGroup>([
  ['general', 'General'],
  ['island:session', 'General'],
  ['plugins', 'Plugins'],
  ['profile', 'Agents & models'],
  ['accounts', 'Agents & models'],
  ['island:skills', 'Agents & models'],
  ['island:memory', 'Agents & models'],
  ['island:instructions', 'Agents & models'],
  ['island:models', 'Agents & models'],
  // An MCP server gives the agent tools, so it is configured where its tools are chosen.
  ['island:mcp-servers', 'Agents & models'],
  ['island:sessions', 'General'],
  ['usage', 'Data'],
  ['traces', 'Data'],
  ['island:backup', 'Data'],
  ['island:past-sessions', 'Data'],
  ['budgets', 'Advanced'],
  ['island:health', 'Advanced'],
])

const groupOf = (section: SettingsSection): SettingsGroup => {
  if (section.value.startsWith('plugin:')) return 'Plugins'
  return fixedGroups.get(section.value) ?? 'Advanced'
}

/** The sections in the fixed group order, a group with no section left out rather than drawn empty. */
const groupSettingsSections = <Section extends SettingsSection>(sections: ReadonlyArray<Section>): ReadonlyArray<SettingsSectionGroupOf<Section>> =>
  settingsGroupOrder.flatMap(title => {
    const grouped = sections.filter(section => groupOf(section) === title)
    return grouped.length === 0 ? [] : [{ title, sections: grouped }]
  })

const settingsFilterNeeded = (count: number): boolean => count > settingsFilterThreshold

/**
 * The groups whose sections match the query, by label and case-insensitively. The shown section stays listed while it
 * does not match: its panel is still drawn beside the list, and a list without it would name nothing.
 */
const filterSettingsGroups = <Section extends SettingsSection>(
  groups: ReadonlyArray<SettingsSectionGroupOf<Section>>,
  options: { readonly query: string; readonly selected: string },
): ReadonlyArray<SettingsSectionGroupOf<Section>> => {
  const needle = options.query.trim().toLowerCase()
  if (needle === '') return groups
  return groups.flatMap(group => {
    const sections = group.sections.filter(section => section.value === options.selected || section.label.toLowerCase().includes(needle))
    return sections.length === 0 ? [] : [{ title: group.title, sections }]
  })
}

/** The list's grouping and filter, as one entry point: the vertical section list reads it, the unit test pins it. */
export const SettingsGroups = { groupOf, group: groupSettingsSections, filter: filterSettingsGroups, filterNeeded: settingsFilterNeeded } as const
