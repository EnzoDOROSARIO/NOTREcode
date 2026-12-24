import { Layouts, type Layout } from '@notrecode/runtime-contracts/layout'
import type { SettingsCategory } from '@notrecode/runtime-contracts/settings-category'
import { withAcronyms } from '@notrecode/web-plugin/settings-form/labels'

/**
 * Settings' section list, as data a unit test pins without a page (DSH's settings shell, VS Code's settings search):
 * what a section is, the generic sections, and the left rail. Finding and grouping them is `settings-filter.ts`, which
 * only an open Settings page loads.
 */

/** A section as the list needs it. `plugin` is the plugin whose settings it covers (`''`: none). */
export interface SettingsSection {
  readonly value: string
  readonly label: string
  readonly group: 'harness' | 'plugins'
  readonly category: SettingsCategory
  readonly plugin: string
  readonly icon: string
  readonly keywords: string
  /** The one line under the section's title. */
  readonly description: string
  /** A panel kind the row opens in the layout instead of a section here (`''`: none); the row ends with ↗. */
  readonly opens?: string
  /** Setting keys the section draws itself: its form leaves them out. */
  readonly draws?: ReadonlyArray<string>
  /**
   * What the section is about, by the param a view asks for (`{ plugin }` on a plugin's page): its `Open …` row binds a
   * view that needs one of these, and leaves out a view that needs any other (r85 forms, item 5).
   */
  readonly subject?: Readonly<Record<string, string>>
}

/** One plugin's settings, as `config.schema` lists them: what the search reads besides the section words. */
interface SettingsIndexPlugin {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly settings: ReadonlyArray<{ readonly key: string; readonly description: string }>
}

export interface SettingsIndex {
  readonly plugins: ReadonlyArray<SettingsIndexPlugin>
  /** The keys that differ from their default (`config.diff`). */
  readonly modified: ReadonlyArray<string>
}

const isOff = (plugin: SettingsIndexPlugin, enabled: ReadonlyArray<string> | undefined) =>
  enabled !== undefined && !enabled.includes(plugin.id) && plugin.settings.some(setting => setting.key === `${plugin.id}.enabled`)

/**
 * The generic sections: one per plugin with settings and no section of its own, drawn as its settings form. A plugin
 * that can be turned off (it has an `<id>.enabled` setting) and that the page knows is off is left out; the runtime's
 * own settings and the web UI's have no switch and are always listed (`enabled` undefined: not known yet).
 */
const genericSections = (
  sections: ReadonlyArray<SettingsSection>,
  index: SettingsIndex,
  enabled: ReadonlyArray<string> | undefined,
): ReadonlyArray<SettingsSection> => {
  // A row that only opens a panel draws no form, so its plugin's settings still get a page of their own.
  const covered = new Set(sections.filter(section => (section.opens ?? '') === '').map(section => section.plugin))
  // Two rows with one name cannot be told apart: a page that shares its link row's name is named as its settings.
  const linked = new Set(sections.filter(section => (section.opens ?? '') !== '').map(section => section.label))
  const labelOf = (title: string) => (linked.has(title) ? `${title} settings` : title)
  return index.plugins
    .filter(plugin => plugin.settings.length > 0 && !covered.has(plugin.id) && !isOff(plugin, enabled))
    .map(plugin => ({
      value: `config:${plugin.id}`,
      label: labelOf(withAcronyms(plugin.title)),
      group: 'plugins',
      category: 'plugins',
      plugin: plugin.id,
      icon: '',
      keywords: plugin.id,
      description: plugin.description,
    }))
}

/** The left rail as Settings' ⋯ menus need it: its folders, and every view on it with its kind, section and folder. */
const rail = (layout: Layout) => {
  const dock = Layouts.docksOf(layout).left
  const folders = dock.folders ?? []
  const railed = dock.group === null ? [] : (layout.groups[dock.group]?.panels ?? [])
  const kept = railed.flatMap(id => {
    const panel = layout.panels[id]
    if (panel === undefined) return []
    const section = typeof panel.params['section'] === 'string' ? panel.params['section'] : ''
    return [{ kind: panel.kind, section, panel: id, folder: folders.find(folder => folder.panels.includes(id))?.id ?? '' }]
  })
  return { folders: folders.map(folder => ({ id: folder.id, name: folder.name })), kept }
}

/** The part of the list the first page load reads. Its search, headings and counts are `settings-filter.ts`. */
export class SettingsGroups {
  static readonly generic = genericSections
  static readonly rail = rail
}
