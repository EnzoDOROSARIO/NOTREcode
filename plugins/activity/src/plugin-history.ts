import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { ActivityFailure, activityFailure } from './contracts.ts'

type PluginHostContracts = typeof import('@notrecode/plugin-host/contracts')

/** The plugin ids one generation holds, from its file keys (`installation/hello.plugin.ts` → `hello`): never its hash. */
const pluginIdsOf = (entry: { readonly files: Readonly<Record<string, string>>; readonly changed?: ReadonlyArray<string> | undefined }): string => {
  const keyed = [...new Set([...(entry.changed ?? []), ...Object.keys(entry.files)])]
  const ids = keyed.map(
    key =>
      key
        .split('/')
        .at(-1)
        ?.replace(/\.plugin\.ts$/u, '') ?? key,
  )
  return ids.length === 0 ? 'plugin set' : ids.join(', ')
}

/**
 * The `plugin` kind of `activity.scan`: plugin generations from `plugins.history`, a rejected or reverted one as a
 * warning, every other as an info row. The plugin host has no package of its own to own this kind, so the activity
 * entry contributes it.
 */
export const pluginHistoryScan = () => {
  // Imported on the first scan, never at boot: a process that does not load plugin files (`plugins.load: off`) must not
  // evaluate the plugin host, exactly as its own boot path promises.
  let contracts: Promise<PluginHostContracts> | undefined
  const hostContracts = () => (contracts ??= import('@notrecode/plugin-host/contracts'))
  return (input: { readonly since: number | null; readonly limit: number }) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const history = yield* kernel.invoke((yield* Effect.promise(hostContracts)).pluginsHistory, {})

      return history
        .filter(entry => input.since === null || entry.at >= input.since)
        .toSorted((left, right) => right.at - left.at || right.id - left.id)
        .slice(0, input.limit)
        .map(entry => ({
          id: `plugin:${entry.id}`,
          kind: 'plugin',
          at: entry.at,
          level: entry.status === 'rejected' || entry.status === 'reverted' ? ('warn' as const) : ('info' as const),
          title: `${pluginIdsOf(entry)} ${entry.status}`,
          detail: entry.reason ?? null,
          thread: null,
          project: null,
          inspect: 'notre plugins history',
        }))
    }).pipe(
      Effect.withSpan('activity scan plugins'),
      // The host is a process-level service: a one-shot process that did not load it can still show every other kind.
      Effect.catchTag('ResolutionError', error =>
        Effect.fail(
          new ActivityFailure(
            error.kind === 'MissingImpl' || error.kind === 'UnknownOperation'
              ? {
                  message: 'Plugin history needs the plugin host, which this process did not load.',
                  hint: 'Run it where plugin files load (`plugins.load` is not `off`, the default for `notre serve`), or drop `plugin` from activity.kinds.',
                }
              : { message: `Reading plugin history failed: ${error.message}`, hint: error.hint },
          ),
        ),
      ),
      Effect.mapError(activityFailure),
    )
}
