import { defaultExposure } from './config.ts'

/**
 * The operations a UI or CLI client needs. Internal (`runs.drive`, `runs.body`), boot-only (`runs.recover`) and
 * plugin-to-plugin (`usage.record`) operations stay local; add them to `server.expose` to serve them anyway.
 */
export const clientOperations: ReadonlyArray<string> = [
  'runtime.info',
  'operations.explain',
  'trust.status',
  // Effective settings for a thread (references and variable names only, never a secret value).
  'config.resolve',
  'threads.create',
  'threads.get',
  'threads.list',
  'threads.watch',
  'threads.rename',
  'threads.archive',
  'threads.unarchive',
  'messages.send',
  'messages.list',
  'messages.watch',
  'presence.get',
  'runs.start',
  'runs.resume',
  'runs.retry',
  'runs.pause',
  'runs.cancel',
  'runs.approve',
  'runs.reject',
  'runs.get',
  'runs.list',
  'runs.watch',
  'runs.kinds',
  'plugins.history',
  'plugins.outcomes',
  // The plugin manager's reads: what the Plugins page and the first-run screen show.
  'plugins.list',
  'plugins.info',
  'packs.list',
  'packs.export',
  'onboarding.status',
  'usage.report',
  'decisions.recent',
  // Per caller: a participant only ever lists, watches or marks its own rows.
  'inbox.list',
  'inbox.watch',
  'inbox.counts',
  'inbox.markRead',
  'inbox.markAllRead',
  // Wake-ups for a thread: the web header's "Wake me when…" menu lists, creates and cancels them.
  'wake.me',
  'triggers.list',
  'triggers.history',
  'triggers.enable',
  'triggers.disable',
]

/**
 * Operations that change which code runs: installing, enabling, configuring or reverting plugins. A plugin runs
 * with the installation's authority, so a client token gets these only when `server.expose` lists `@admin`.
 */
export const adminOperations: ReadonlyArray<string> = [
  'plugins.revert',
  'plugins.install',
  'plugins.update',
  'plugins.sync',
  'plugins.remove',
  'plugins.enable',
  'plugins.disable',
  'plugins.configure',
  'packs.install',
]

export const adminExposure = '@admin'

/** `server.expose` with `@default` expanded, in list order, deduplicated. Entry points that bind the transport use this. */
export const exposureOf = (expose: ReadonlyArray<string>) => [
  ...new Set(expose.flatMap(id => (id === defaultExposure ? clientOperations : id === adminExposure ? adminOperations : [id]))),
]
