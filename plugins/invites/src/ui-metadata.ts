import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Invitations: one list per thread, read from the panel’s `threadId`, so two threads’ panels stay apart. */
export const invitePanel = {
  _tag: 'PanelKind',
  plugin: 'invites',
  id: 'invite',
  title: 'Invite people to this thread',
  icon: 'users',
  multiple: true,
  params: ['threadId'],
  paletteLabel: 'Invite people to this thread',
  description: 'Who is invited to this thread, and the links that let them in.',
  source: { _tag: 'Island', module: '@maocode/invites/ui/invite' },
} satisfies UiContribution
