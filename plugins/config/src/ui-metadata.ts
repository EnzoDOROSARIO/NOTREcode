import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Settings › Profile: the active profile, where it comes from, and the others to switch to. */
export const profileSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'config',
  id: 'profile',
  title: 'Profile',
  group: 'harness',
  category: 'models',
  icon: 'users',
  // The palette ranks a subsequence of label then keywords: "switch profile" needs a profile word after "switch".
  keywords: 'switch profiles theme layout preset',
  description: 'The active profile, where it comes from, and the others to switch to.',
  source: { _tag: 'Island', module: '@maocode/config/ui/profiles' },
} satisfies UiContribution
