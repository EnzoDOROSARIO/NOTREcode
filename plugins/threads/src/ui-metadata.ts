import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * Threads: every thread, grouped by state or project, searchable, with its row actions. One list, so no param; the
 * left sidebar holds it by default (the shell's default layout names this kind).
 */
export const threadListPanel = {
  _tag: 'PanelKind',
  plugin: 'threads',
  id: 'threads',
  title: 'Threads',
  icon: 'threads',
  multiple: false,
  description: 'Every thread, grouped by state or project, with search, filters and row actions.',
  keywords: 'conversations sessions history sidebar',
  source: { _tag: 'Island', module: '@maocode/threads/ui/thread-list' },
} satisfies UiContribution

/** A phone's new-thread page opens on the threads to resume, above its composer (plans/09-decisions.md, Phone landing). */
export const phoneLandingThreads = {
  _tag: 'SlotItem',
  plugin: 'threads',
  slot: 'shell.phone-landing',
  id: 'threads:landing',
  title: 'Threads',
  rank: 100,
  source: { _tag: 'Island', module: '@maocode/threads/ui/thread-list-landing' },
} satisfies UiContribution
