import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * The Memory panel: the notes agents remember across threads, searched, added and forgotten. `rail: true` gives it a tab
 * in the left rail; the palette opens it in the main area (`opensIn: 'main'`). Settings › Memory keeps only the plugin's
 * configuration (`MemoryConfig`: search, rerank, supersede advice and redact literals).
 */
export const memoryPanel = {
  _tag: 'PanelKind',
  plugin: 'memory',
  id: 'memory',
  title: 'Memory',
  icon: 'chat',
  multiple: false,
  rail: true,
  opensIn: 'main',
  description: 'What agents remember across threads: notes, archived notes and proposed changes to review.',
  keywords: 'memory notes remember forget search review archive',
  source: { _tag: 'Island', module: '@notrecode/memory/ui/memory' },
} satisfies UiContribution
