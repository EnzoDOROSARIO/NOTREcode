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

/**
 * Share, in the thread header (multiplayer M8): Google Docs' share dialog, who has access with their role and Remove,
 * each invitation's guests with Remove or Revoke. Kept on a phone's header (`pinned`), as Docs keeps Share in its top bar;
 * it draws nothing for a person who may not manage the thread.
 */
export const shareButton = {
  _tag: 'SlotItem',
  plugin: 'invites',
  slot: 'thread.header.actions',
  id: 'invites.share',
  title: 'Share',
  pinned: true,
  source: { _tag: 'Island', module: '@maocode/invites/ui/share' },
} satisfies UiContribution
