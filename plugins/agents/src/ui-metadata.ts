import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The Agents panel (DSH's Agents › Directory) as data, in the shape `ui.contributions` lists. `multiple: true`: two
 * panels are two independent views, each with its own selected agent, tab and half-typed edits (writing plugins, rule 7).
 */
export const agentsPanel = {
  _tag: 'PanelKind',
  plugin: 'agents',
  id: 'agents',
  title: 'Agents',
  description: 'Saved @handles with a brief, a model and tools: edit one, or start a thread that runs it.',
  // A name from the page's outline set (`@maocode/web-plugin/icons`).
  icon: 'users',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/agents/ui/agents' },
} satisfies UiContribution
