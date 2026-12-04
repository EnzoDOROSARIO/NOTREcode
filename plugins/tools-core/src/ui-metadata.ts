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

/** The composer's `@f:`: the workspace's files and folders, ranked by `fs.mentions` (the .gitignore-aware walk). */
export const filesMentionSource = {
  _tag: 'MentionSource',
  plugin: 'tools-core',
  id: 'tools-core.files',
  kind: 'file',
  alias: 'f',
  title: 'Threads and files',
  icon: 'file',
  rank: 30,
  operation: 'fs.mentions',
  input: { query: '{query}', limit: '{limit}' },
  list: 'paths',
  layout: 'paths',
  needsThread: true,
  chip: { label: ['{target|name}'], card: ['{target}'] },
} satisfies UiContribution
