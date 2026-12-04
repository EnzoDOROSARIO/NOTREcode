import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Approval mode: one control per thread, read from the panel’s `threadId`, so two threads’ panels stay apart. */
export const approvalModePanel = {
  _tag: 'PanelKind',
  plugin: 'tools-core',
  id: 'approval-mode',
  title: 'Approval mode',
  icon: 'check',
  multiple: true,
  params: ['threadId'],
  description: 'Which tool calls in this thread wait for a person.',
  source: { _tag: 'Island', module: '@maocode/tools-core/ui/approval-mode' },
} satisfies UiContribution
