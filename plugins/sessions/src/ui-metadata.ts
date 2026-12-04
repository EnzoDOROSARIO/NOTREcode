import type { UiContribution } from '@maocode/runtime-contracts/ui'

/** Settings › Past sessions: the sessions other harnesses recorded, read and imported. Listed while sessions is on. */
export const pastSessionsSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'sessions',
  id: 'past-sessions',
  title: 'Past sessions',
  group: 'harness',
  category: 'data',
  icon: 'search',
  keywords: 'past sessions import history claude codex archive',
  description: 'Sessions imported from other harnesses.',
  rank: 10,
  source: { _tag: 'Island', module: '@maocode/sessions/ui/past-sessions' },
  // The island draws the per-source settings as its Sources toggle list.
  draws: ['sessions.sources'],
} satisfies UiContribution
