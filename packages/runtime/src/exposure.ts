import { defaultExposure } from './config.ts'

/**
 * The operations a UI or CLI client needs. Internal (`runs.drive`, `runs.body`), boot-only (`runs.recover`) and
 * plugin-to-plugin (`usage.record`) operations stay local; add them to `server.expose` to serve them anyway.
 */
export const clientOperations: ReadonlyArray<string> = [
  'runtime.info',
  'operations.explain',
  'trust.status',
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
  'plugins.revert',
  'plugins.outcomes',
  'usage.report',
  'decisions.recent',
  // Per caller: a participant only ever lists, watches or marks its own rows.
  'inbox.list',
  'inbox.watch',
  'inbox.counts',
  'inbox.markRead',
  'inbox.markAllRead',
]

/** `server.expose` with `@default` expanded, in list order, deduplicated. Entry points that bind the transport use this. */
export const exposureOf = (expose: ReadonlyArray<string>) => [...new Set(expose.flatMap(id => (id === defaultExposure ? clientOperations : [id])))]
