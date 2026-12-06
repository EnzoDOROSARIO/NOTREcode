import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * Settings › Profile: your picture, name and color, and the nicknames you keep for others, an Effect UI island
 * (`./ui/profile.ts`) over the participants operations. General, first: how you appear is the person's own setting, not
 * one plugin's configuration. Disabling the plugin removes the section with the operations it writes through.
 */
export const profileSection = {
  _tag: 'SettingsSection',
  plugin: 'participants',
  id: 'participants.profile',
  title: 'Profile',
  group: 'plugins',
  category: 'general',
  icon: 'users',
  rank: 0,
  keywords: 'profile name display name avatar picture photo color nickname people participants',
  source: { _tag: 'Island', module: '@maocode/participants/ui/profile' },
} satisfies UiContribution
