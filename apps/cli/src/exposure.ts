/**
 * The operations a UI or CLI client may reach over the transport, mirroring the runtime's server profile allowlist
 * (`packages/runtime/src/server.ts`). It is copied because `@maocode/runtime` does not export it and the CLI binds the
 * transport itself to honour `--port`; keep the two lists in step, or export one from the runtime.
 */
export const clientOperations: ReadonlyArray<string> = [
  'runtime.info',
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
]

export const defaultExposure = '@default'

/** `server.expose` with `@default` expanded, exactly as the runtime's server profile does it. */
export const exposureOf = (expose: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(expose.flatMap(id => (id === defaultExposure ? clientOperations : [id]))),
]
