import { contributeUi } from '@maocode/docklayout/contracts'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { pluginPackageRoot } from './package-root.ts'
import { PluginControl } from './plugin-control.ts'

/** The kinds the settings registry shows. */
const Kind = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/))

/** What `plugins.builtin.activity.config` holds. */
const ActivityConfig = Schema.Struct({
  /** The kinds to fan out over. Default `run`, `decision`, `trace`, `health`, `trigger`, `plugin`, `session`. */
  kinds: Schema.optionalKey(Schema.Array(Kind)).annotate({
    description: 'The kinds to fan out over. Default `run`, `decision`, `trace`, `health`, `trigger`, `plugin`, `session`.',
  }),
  /** Newest n entries `activity.list` returns when the caller names none. Default 100. */
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))).annotate({
    description: 'Newest n entries `activity.list` returns when the caller names none. Default 100.',
  }),
})

type ActivityModule = typeof import('@maocode/activity')
type PluginHostContracts = typeof import('@maocode/plugin-host/contracts')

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

/** A plugin generation as the timeline shows it: a rejected or reverted one is a warning, every other an info row. */
const scanPlugins = (activity: ActivityModule) => {
  // Imported on the first scan, never at boot: a process that does not load plugin files (`plugins.load: off`) must not
  // evaluate the plugin host, exactly as its own boot path promises.
  let contracts: Promise<PluginHostContracts> | undefined
  const hostContracts = () => (contracts ??= import('@maocode/plugin-host/contracts'))
  return {
    run: (input: { readonly since: number | null; readonly limit: number }) =>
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
            inspect: 'mao plugins history',
          }))
      }).pipe(
        Effect.withSpan('activity scan plugins'),
        // The host is a process-level service: a one-shot process that did not load it can still show every other kind.
        Effect.catchTag('ResolutionError', error =>
          Effect.fail(
            new activity.ActivityFailure(
              error.kind === 'MissingImpl' || error.kind === 'UnknownOperation'
                ? {
                    message: 'Plugin history needs the plugin host, which this process did not load.',
                    hint: 'Run it where plugin files load (`plugins.load` is not `off`, the default for `mao serve`), or drop `plugin` from activity.kinds.',
                  }
                : { message: `Reading plugin history failed: ${error.message}`, hint: error.hint },
            ),
          ),
        ),
        Effect.mapError(activity.activityFailure),
      ),
  }
}

/**
 * `activity.list` (`mao activity`): one newest-first timeline over the kinds owners contribute to `activity.scan`. On by
 * default: nothing runs until it is called, no persistence of its own, and its module is imported only when enabled.
 *
 * The `plugin` kind is contributed here rather than in a plugin package: the runtime owns the plugin host, so the
 * plugin-history read has no package of its own. The exposure entries, the Activity panel and the fan-out live in
 * `@maocode/activity`; this built-in turns them into contributions.
 */
export const activityBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'activity',
    description:
      'What happened recently in this installation: runs, guard decisions, traces, background failures, trigger fires, plugin generations and server sessions as one newest-first timeline, with the kinds that could not be read and the ones the caller may not read.',
    enabledByDefault: true,
    config: ActivityConfig,
    manifest: { capabilities: { operations: ['activity.list', 'activity.scan'], permissions: ['fs'] } },
    // Imported with the config Schema only; the plugin module loads when the entry is enabled.
    load: async config => {
      const [activity, exposures] = await Promise.all([import('@maocode/activity'), import('@maocode/activity/exposures')])
      const tools = exposeTools({ name: 'activity', entries: exposures.activityExposureEntries })
      const plugin = activity.activityPlugin(config)
      const plugins = scanPlugins(activity)
      return [
        definePlugin({
          id: 'activity',
          version: '0.1.0',
          operations: plugin.operations ?? [],
          setup: Effect.gen(function* () {
            const active = yield* (yield* PluginControl).active
            const packageRoot = pluginPackageRoot('@maocode/activity')
            return [
              ...(yield* plugin.setup),
              // The plugin host has no package of its own to own this kind, and this built-in is what loads it.
              contribute(activity.activityScan).impl({ name: 'plugin-host', match: { keys: ['plugin'] }, run: plugins.run }),
              // `tools.exposed` belongs to the mcp built-in; the layout's operations to the layout built-in.
              ...(active.builtin.includes('mcp') ? [tools] : []),
              // A compiled `mao` has no package folder to serve `ui/` from: the operations load, the Activity panel does not.
              ...(active.builtin.includes('docklayout') && packageRoot !== undefined
                ? [
                    // Loaded here, never at boot: the UI reader is only reachable from a layout generation with a package root.
                    yield* (yield* Effect.promise(() => import('@maocode/docklayout/serve-ui'))).serveUiFolder({ plugin: 'activity', root: packageRoot }),
                    contributeUi({ plugin: 'activity', entries: [exposures.activityPanel] }),
                  ]
                : []),
            ]
          }),
        }),
      ]
    },
  })
