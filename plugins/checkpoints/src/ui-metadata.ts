import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Checkpoints: one list per thread, read from the panel’s `threadId`, so two threads’ panels stay apart. */
export const checkpointsPanel = {
  _tag: 'PanelKind',
  plugin: 'checkpoints',
  id: 'checkpoints',
  title: 'Checkpoints',
  icon: 'history',
  multiple: true,
  params: ['threadId'],
  description: 'The points this thread can rewind to, and what changed since each.',
  source: { _tag: 'Island', module: '@maocode/checkpoints/ui/checkpoints' },
} satisfies UiContribution
