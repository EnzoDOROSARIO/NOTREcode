import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Usage as a panel: tokens and cost by model, account and thread. `rail: true` gives it a tab in the left rail. */
export const usagePanel = {
  _tag: 'PanelKind',
  plugin: 'usage',
  id: 'usage',
  title: 'Usage',
  icon: 'clock',
  multiple: false,
  rail: true,
  description: 'Tokens and cost by model, account and thread',
  source: { _tag: 'Island', module: '@maocode/observability/ui/usage' },
} satisfies UiContribution

/** Settings › Usage: the same view as the panel. Listed while usage is on. */
export const usageSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'usage',
  id: 'usage',
  title: 'Usage',
  group: 'harness',
  category: 'data',
  icon: 'clock',
  keywords: 'tokens cost spend model account thread chart',
  description: 'Tokens and cost by model, account and thread.',
  source: { _tag: 'Island', module: '@maocode/observability/ui/usage' },
} satisfies UiContribution

/** Traces as a panel: the stored spans and the run inspector. Exists while tracing is on, in the left rail. */
export const tracesPanel = {
  _tag: 'PanelKind',
  plugin: 'tracing',
  id: 'traces',
  title: 'Traces',
  icon: 'search',
  multiple: false,
  rail: true,
  description: 'Spans of turns, tool calls and operations, slowest first',
  source: { _tag: 'Island', module: '@maocode/observability/ui/traces' },
} satisfies UiContribution

/** Settings › Traces: the same view as the panel. Listed while tracing is on. */
export const tracesSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'tracing',
  id: 'traces',
  title: 'Traces',
  group: 'harness',
  category: 'data',
  icon: 'search',
  keywords: 'spans slow errors runs operations',
  description: 'Spans of turns, tool calls and operations, slowest first.',
  source: { _tag: 'Island', module: '@maocode/observability/ui/traces' },
} satisfies UiContribution
