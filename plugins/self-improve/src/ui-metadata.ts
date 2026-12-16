import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The Improve panel: the installation's own friction and proposals, reviewed by a person. `rail: true` gives it a tab in
 * the left rail; the palette opens it in the main area (`opensIn: 'main'`). Settings › Self-improve keeps only the
 * plugin's configuration (`SelfImproveOptions`: collectors, thresholds, the model review and the retro loop).
 */
export const improvePanel = {
  _tag: 'PanelKind',
  plugin: 'self-improve',
  id: 'improve',
  title: 'Improve',
  icon: 'plan',
  multiple: false,
  rail: true,
  opensIn: 'main',
  description: 'Friction notrecode recorded, and what to change.',
  keywords: 'improve friction proposals retro review',
  source: { _tag: 'Island', module: '@notrecode/self-improve/ui/improve' },
} satisfies UiContribution
