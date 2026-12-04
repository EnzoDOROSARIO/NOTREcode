import type { PluginAnatomy } from '../contracts.ts'

/**
 * The Anatomy card's data (plans/work/plugins-page.md §4.1): one plugin as three columns, what it needs, the plugin with
 * the operations it serves, and what it reaches (UI, commands, screens, other plugins' operations by phase), built from
 * the same `plugins.anatomy` the Contributions and Dependencies tabs read. The same graph as a mermaid `flowchart LR`
 * for the Diagram toggle.
 */

export type AnatomyColumn = 'needs' | 'plugin' | 'reaches'

interface AnatomyGroup {
  readonly column: AnatomyColumn
  readonly id: string
  readonly title: string
  /** What a folded group says: `45 operations`. */
  readonly noun: string
  readonly items: ReadonlyArray<string>
}

/** Over this many pieces the card folds each group to its count (an expander opens one). */
const foldOver = 40
/** At this many pieces a diagram is a wall: the toggle is not offered. */
const diagramUnder = 60

const groupsOf = (anatomy: PluginAnatomy): ReadonlyArray<AnatomyGroup> => {
  const phases = [...new Set(anatomy.contributions.map(each => each.phase))]
  const all: ReadonlyArray<AnatomyGroup> = [
    { column: 'needs', id: 'requires', title: 'Plugins', noun: 'plugins', items: anatomy.requires.map(each => each.id) },
    { column: 'needs', id: 'calls', title: 'Calls', noun: 'operations', items: anatomy.calls },
    { column: 'plugin', id: 'operations', title: '', noun: 'operations', items: anatomy.operations },
    {
      column: 'reaches',
      id: 'ui',
      title: 'UI',
      noun: 'UI pieces',
      items: anatomy.ui.map(each => (each.slot === null ? `${each.title} · ${each.kind}` : `${each.title} · ${each.slot}`)),
    },
    { column: 'reaches', id: 'cli', title: 'Commands', noun: 'commands', items: anatomy.cli.map(each => each.command) },
    { column: 'reaches', id: 'tui', title: 'Terminal', noun: 'screens', items: anatomy.tui.map(each => each.title) },
    ...phases.map((phase): AnatomyGroup => ({
      column: 'reaches',
      id: `phase:${phase}`,
      title: phase,
      noun: `${phase} contributions`,
      items: anatomy.contributions.filter(each => each.phase === phase).map(each => each.operation),
    })),
  ]
  return all.filter(group => group.items.length > 0)
}

const nodeCount = (anatomy: PluginAnatomy) => groupsOf(anatomy).reduce((total, group) => total + group.items.length, 0)

const folds = (anatomy: PluginAnatomy) => nodeCount(anatomy) > foldOver

const diagramOffered = (anatomy: PluginAnatomy) => nodeCount(anatomy) < diagramUnder

/** Text inside a mermaid label: quotes would end it. */
const label = (text: string) => text.replaceAll('"', "'")

/**
 * The plugin's web as a mermaid flowchart: the plugins it needs point at it, it points at one node per group it reaches
 * (`observe · 9`), and the plugins that need it point at it dashed. One node per group, not per operation, so a plugin
 * with forty operations still draws as a picture rather than a list.
 */
const mermaid = (anatomy: PluginAnatomy): string => {
  const count = (group: AnatomyGroup) => (group.items.length === 1 ? (group.items[0] ?? '') : `${group.items.length} ${group.noun}`)
  const served = groupsOf(anatomy).find(group => group.column === 'plugin')
  const lines = ['flowchart LR', `  plugin["${label(served === undefined ? anatomy.name : `${anatomy.name} · ${count(served)}`)}"]`]
  anatomy.requires.forEach((each, index) => lines.push(`  need${index}["${label(each.id)}"] --> plugin`))
  groupsOf(anatomy)
    .filter(group => group.column === 'reaches')
    .forEach((group, index) =>
      lines.push(`  plugin --> reach${index}["${label(`${group.title} · ${group.items.length === 1 ? (group.items[0] ?? '') : group.items.length}`)}"]`),
    )
  ;[...anatomy.dependents.turnsOff, ...anatomy.dependents.degrades].forEach((id, index) => lines.push(`  dependent${index}["${label(id)}"] -.-> plugin`))
  return lines.join('\n')
}

export class AnatomyCard {
  static readonly groups = groupsOf
  static readonly folds = folds
  static readonly diagramOffered = diagramOffered
  static readonly mermaid = mermaid
}
