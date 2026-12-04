import type { PluginSummary } from '@maocode/plugin-manager/contracts'
import { SettingsCategory, settingsCategoryTitles } from '@maocode/runtime-contracts/settings-category'
import type { PluginOrigin, PluginStatusFilter } from './url-state.ts'

/**
 * Settings › Plugins' list as data a unit test pins without a page: the plugins under the Settings headings they declare
 * as their area (dshfiles' plugins page groups by category with `on/total`), filtered by where they come from and by
 * status (dshfiles' two segments, VS Code's `@installed` / `@disabled`), and by the search words.
 */

interface PluginFilter {
  readonly query: string
  readonly origin: PluginOrigin
  readonly status: PluginStatusFilter
}

interface PluginGroup {
  readonly area: SettingsCategory
  readonly title: string
  readonly on: number
  readonly total: number
  readonly plugins: ReadonlyArray<PluginSummary>
}

const isOn = (plugin: PluginSummary) => plugin.status !== 'disabled'

const needsAttention = (plugin: PluginSummary) => plugin.status === 'failed' || plugin.missing.length > 0 || plugin.onboarding > 0

const inStatus = (plugin: PluginSummary, status: PluginStatusFilter) =>
  status === 'all' || (status === 'on' ? isOn(plugin) : status === 'off' ? !isOn(plugin) : needsAttention(plugin))

const inOrigin = (plugin: PluginSummary, origin: PluginOrigin) => origin === 'all' || (origin === 'builtin') === (plugin.kind === 'builtin')

const matchesQuery = (plugin: PluginSummary, query: string) => {
  const haystack = `${plugin.id} ${plugin.name} ${plugin.description} ${plugin.kind}`.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

/** The plugins the filters keep, in list order. */
const visible = (plugins: ReadonlyArray<PluginSummary>, filter: PluginFilter): ReadonlyArray<PluginSummary> =>
  plugins.filter(plugin => inOrigin(plugin, filter.origin) && inStatus(plugin, filter.status) && matchesQuery(plugin, filter.query))

/** How many each status segment would show under the origin and the search. */
const counts = (plugins: ReadonlyArray<PluginSummary>, filter: PluginFilter) => {
  const kept = plugins.filter(plugin => inOrigin(plugin, filter.origin) && matchesQuery(plugin, filter.query))
  return {
    all: kept.length,
    on: kept.filter(isOn).length,
    off: kept.filter(plugin => !isOn(plugin)).length,
    attention: kept.filter(needsAttention).length,
  } satisfies Record<PluginStatusFilter, number>
}

/** A plugin that declares no area (an installed one) sits under Plugins. */
const areaOf = (plugin: PluginSummary): SettingsCategory => plugin.area ?? 'plugins'

/** The plugins under their headings, in the Settings order; an empty heading is left out. */
const group = (plugins: ReadonlyArray<PluginSummary>): ReadonlyArray<PluginGroup> =>
  SettingsCategory.literals.flatMap(area => {
    const grouped = plugins.filter(plugin => areaOf(plugin) === area)
    return grouped.length === 0 ? [] : [{ area, title: settingsCategoryTitles[area], on: grouped.filter(isOn).length, total: grouped.length, plugins: grouped }]
  })

export class PluginGroups {
  static readonly visible = visible
  static readonly counts = counts
  static readonly group = group
  static readonly isOn = isOn
  static readonly needsAttention = needsAttention
}
