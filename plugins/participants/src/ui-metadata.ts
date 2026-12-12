import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/**
 * Settings › You: your picture, name and color, and the nicknames you keep for others, an Effect UI island
 * (`./ui/profile.ts`) over the participants operations. General, first: how you appear is the person's own setting, not
 * one plugin's configuration. The config plugin's Settings › Profiles is the other identity word: that one switches the
 * versioned configuration profiles, this one is the person. Disabling the plugin removes the section with the operations
 * it writes through.
 */
export const profileSection = {
  _tag: 'SettingsSection',
  plugin: 'participants',
  id: 'participants.profile',
  title: 'You',
  group: 'plugins',
  category: 'general',
  icon: 'users',
  rank: 0,
  keywords: 'participant user profile identity me name display name avatar picture photo color colour nickname people',
  source: { _tag: 'Island', module: '@notrecode/participants/ui/profile' },
} satisfies UiContribution
