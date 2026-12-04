import type { UiContribution } from '@maocode/runtime-contracts/ui'
import type { PluginUiReach } from './contracts.ts'

/** `prefix.*` matches every operation under the prefix; any other pattern is one operation id. */
const matchesOperation = (pattern: string, id: string) => (pattern.endsWith('.*') ? id.startsWith(pattern.slice(0, -1)) : pattern === id)

const uiKinds = {
  PanelKind: 'panel',
  SlotItem: 'slot',
  SettingsSection: 'settings',
  ToolView: 'tool-view',
  ComposerCommand: 'composer-command',
  MentionSource: 'mention',
  PaletteScope: 'palette-scope',
  PageCommand: 'page-command',
  SettingControl: 'setting-control',
} satisfies Record<UiContribution['_tag'], string>

const titleOf = (contribution: UiContribution): string => {
  switch (contribution._tag) {
    case 'ToolView':
      return contribution.label
    case 'SlotItem':
    case 'SettingControl':
      return contribution.title ?? contribution.id
    default:
      return contribution.title
  }
}

/** One UI contribution as the Plugins page and the CLI list it. */
const uiReachOf = (contribution: UiContribution): PluginUiReach => ({
  plugin: contribution.plugin,
  kind: uiKinds[contribution._tag],
  id: contribution.id,
  title: titleOf(contribution),
  slot: contribution._tag === 'SlotItem' ? contribution.slot : null,
})

/** A plugin as the dependents walk needs it. */
interface Node {
  readonly id: string
  readonly configured: boolean
  readonly requires: ReadonlyArray<string>
  /** Operation ids or `prefix.*` patterns it calls or requires. */
  readonly calls: ReadonlyArray<string>
}

/**
 * Who depends on `id`: the turned-on plugins that require it, directly or through one another (they go off with it),
 * and the ones that only call an operation it serves (they stay on and lose that feature).
 */
const dependentsOf = (options: { readonly id: string; readonly served: ReadonlyArray<string>; readonly nodes: ReadonlyArray<Node> }) => {
  const off = new Set([options.id])
  let grew = true
  while (grew) {
    grew = false
    for (const node of options.nodes)
      if (node.configured && !off.has(node.id) && node.requires.some(required => off.has(required))) {
        off.add(node.id)
        grew = true
      }
  }
  off.delete(options.id)
  const turnsOff = options.nodes.filter(node => off.has(node.id)).map(node => node.id)
  const degrades = options.nodes
    .filter(
      node =>
        node.configured &&
        node.id !== options.id &&
        !off.has(node.id) &&
        node.calls.some(pattern => options.served.some(operation => matchesOperation(pattern, operation))),
    )
    .map(node => node.id)
  return { turnsOff, degrades }
}

export class Anatomy {
  static readonly matchesOperation = matchesOperation
  static readonly uiReachOf = uiReachOf
  static readonly dependentsOf = dependentsOf
}
