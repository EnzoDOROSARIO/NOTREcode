import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The Instructions panel: the instruction files every agent reads, and why each applies. `rail: true` gives it a tab in
 * the left rail; the palette opens it in the main area (`opensIn: 'main'`). Settings › Instructions keeps only the
 * plugin's configuration (`nativeRules` and `globalRules`).
 */
export const instructionsPanel = {
  _tag: 'PanelKind',
  plugin: 'instructions',
  id: 'instructions',
  title: 'Instructions',
  icon: 'plan',
  multiple: false,
  rail: true,
  opensIn: 'main',
  description: 'The instruction files every agent reads, and why each applies.',
  keywords: 'instructions agents md rules files',
  source: { _tag: 'Island', module: '@notrecode/instructions/ui/instructions' },
} satisfies UiContribution
