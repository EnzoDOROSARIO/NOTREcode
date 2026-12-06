import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The UI kit panel as data, in the shape `ui.contributions` lists, so the launcher and the palette open it without
 * loading a view. `multiple: true`: two panels keep their own search, component, scheme and width (writing plugins rule 7).
 */
export const kitPanel = {
  _tag: 'PanelKind',
  plugin: 'ui-kit',
  id: 'ui-kit',
  title: 'UI kit',
  description: 'Every shared component in its variants and states, and every design token.',
  icon: 'panel',
  multiple: true,
  source: { _tag: 'Island', module: '@maocode/ui-kit/ui/kit' },
} satisfies UiContribution
