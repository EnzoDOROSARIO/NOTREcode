import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * A closed ```` ```mermaid ```` fence drawn as its diagram (`markdown.code:mermaid`): the timeline's answers, the
 * backlog's Markdown, a plugin's anatomy card. The block keeps its bar, language and Copy; with this plugin off the
 * fence stays code.
 */
export const mermaidBlock = {
  _tag: 'SlotItem',
  plugin: 'diagrams',
  slot: 'markdown.code:mermaid',
  id: 'diagrams.mermaid',
  title: 'Mermaid diagram',
  source: { _tag: 'Island', module: '@notrecode/diagrams/ui/mermaid' },
} satisfies UiContribution
