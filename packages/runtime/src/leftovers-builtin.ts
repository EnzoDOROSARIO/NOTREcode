import { contributeUi } from '@maocode/docklayout/contracts'
import { definePlugin } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { pluginPackageRoot } from './package-root.ts'
import { PluginControl } from './plugin-control.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** The kinds the settings registry shows. */
const Kind = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/))

/** What `plugins.builtin.leftovers.config` holds. */
const LeftoversConfig = Schema.Struct({
  /** The kinds to fan out over. Default `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`. */
  kinds: Schema.optionalKey(Schema.Array(Kind)).annotate({
    description: 'The kinds to fan out over. Default `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`.',
  }),
  /** Grace period: a leftover younger than this many days is left alone. Default 7. */
  olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: 'Grace period: a leftover younger than this many days is left alone. Default 7.',
  }),
})

/**
 * `leftovers.list` / `leftovers.remove` (`mao leftovers`): orphaned processes, thread workspaces whose thread is archived
 * or gone, parked runs and expired artifacts, each removed through the operation that owns it. On by default: nothing
 * runs until it is called, and its module is imported only when enabled.
 */
export const leftoversBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'leftovers',
    description:
      'What the installation no longer needs: orphaned processes, thread workspaces of archived or purged threads, parked runs, expired artifacts, and anything a starter recorded as owned whose owner is gone. One preview, and a removal that only touches what the preview still shows; processes are stopped through processes.stop, never by pid, and an owned record is only removed on the proof it carries.',
    enabledByDefault: true,
    config: LeftoversConfig,
    manifest: { capabilities: { operations: ['leftovers.list', 'leftovers.remove'], permissions: ['fs'] } },
    // Imported with the config Schema only; the plugin module loads when the entry is enabled.
    load: async config => {
      const [{ leftoversPlugin }, { leftoversExposureEntries, leftoversSettingsSection }] = await Promise.all([
        loadPlugin('@maocode/leftovers'),
        import('@maocode/leftovers/exposures'),
      ])
      const exposures = exposeTools({ name: 'leftovers', entries: leftoversExposureEntries })
      const plugin = leftoversPlugin(config)
      return [
        definePlugin({
          id: 'leftovers',
          version: '0.1.0',
          operations: plugin.operations ?? [],
          setup: Effect.gen(function* () {
            const active = yield* (yield* PluginControl).active
            const packageRoot = pluginPackageRoot('@maocode/leftovers')
            return [
              ...(yield* plugin.setup),
              // `tools.exposed` belongs to the mcp built-in; the layout's two operations to the layout built-in.
              ...(active.builtin.includes('mcp') ? [exposures] : []),
              // A compiled `mao` has no package folder: the embedded UI map serves the Settings page instead (`root` may be
              // undefined, and `ui.module` answers from the bundle).
              ...(active.builtin.includes('docklayout')
                ? [
                    yield* (yield* Effect.promise(() => import('@maocode/docklayout/serve-ui'))).serveUiFolder({ plugin: 'leftovers', root: packageRoot }),
                    contributeUi({ plugin: 'leftovers', entries: [leftoversSettingsSection] }),
                  ]
                : []),
            ]
          }),
        }),
      ]
    },
  })
