import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * Share, in the thread header (multiplayer M8, rebuilt in owner round 38): the one place to invite — Copy link, invite by
 * name, everyone with access with their role, and who approves others' agent changes. Kept on a phone's header (`pinned`),
 * as Docs keeps Share in its top bar; it draws nothing for a person who may not manage the thread.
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
