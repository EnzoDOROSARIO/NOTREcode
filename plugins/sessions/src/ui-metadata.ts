import type { UiContribution } from '@notrecode/runtime-contracts/ui'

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
  source: { _tag: 'Island', module: '@notrecode/sessions/ui/past-sessions' },
  // The island draws the per-source settings as its Sources toggle list.
  draws: ['sessions.sources'],
} satisfies UiContribution

/**
 * The thread list's DSH group (`sidebar.sections`, under the list in its dock): DSH's own sessions, newest first, each
 * opening as a read-only thread. Drawn only while `sessions.dshLive` is on: the plugin contributes it then.
 */
export const dshSidebarSection = {
  _tag: 'SlotItem',
  plugin: 'sessions-dsh',
  slot: 'sidebar.sections',
  id: 'sessions.dsh',
  title: 'DSH sessions',
  source: { _tag: 'Island', module: '@notrecode/sessions/ui/dsh-sessions' },
} satisfies UiContribution

/**
 * A DSH session's composer place (`thread.composer`, standing in for the composer card on a `dsh:` thread): the thread
 * is DSH's, read here and answered there, so one line says so and links to it (Google Docs' "View only" bar).
 */
export const dshReadOnlyComposer = {
  _tag: 'SlotItem',
  plugin: 'sessions-dsh',
  slot: 'thread.composer',
  id: 'sessions.dsh-read-only',
  title: 'Read-only DSH session',
  replace: 'core:composer',
  when: [{ param: 'threadId', prefix: 'dsh:' }],
  source: { _tag: 'Island', module: '@notrecode/sessions/ui/dsh-read-only' },
} satisfies UiContribution

/**
 * A DSH session's meter line (`thread.composer.meter`, standing in for NOTREcode's on a `dsh:` thread): DSH's own turn and
 * step counts, since notrecode's figures count notrecode's runs and a DSH thread has none.
 */
export const dshMeter = {
  _tag: 'SlotItem',
  plugin: 'sessions-dsh',
  slot: 'thread.composer.meter',
  id: 'sessions.dsh-meter',
  title: 'DSH session meter',
  replace: 'core:meter',
  when: [{ param: 'threadId', prefix: 'dsh:' }],
  source: { _tag: 'Island', module: '@notrecode/sessions/ui/dsh-meter' },
} satisfies UiContribution

/**
 * A DSH session's card in the thread's context column (on any thread; it shows only where `sessions.dshGet` answers, a
 * `dsh:` thread): which harness the thread belongs to and the folder it works in, as t3code's and DSH's side cards name
 * where a thread runs.
 */
export const dshContextCard = {
  _tag: 'ContextCard',
  plugin: 'sessions-dsh',
  id: 'dsh-session',
  title: 'DSH session',
  icon: 'folder',
  rank: 100,
  query: { operation: 'sessions.dshGet', input: { thread: '{threadId}' } },
  has: { field: 'thread' },
  summary: ['DSH · {cwd}', 'DSH'],
  facts: [
    { label: 'Harness', value: ['DSH'], icon: 'monitor' },
    { label: 'Folder', value: ['{cwd}'], icon: 'folder' },
  ],
} satisfies UiContribution
