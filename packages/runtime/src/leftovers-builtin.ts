import { PluginControl } from '@notrecode/runtime-contracts/services'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** The kinds the settings registry shows. */
const Kind = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/))

/** What `plugins.builtin.leftovers.config` holds. */
const LeftoversConfig = Schema.Struct({
  /** The kinds to fan out over. Default `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`, and `worker-run` where the fleet coordinator runs. */
  kinds: Schema.optionalKey(Schema.Array(Kind)).annotate({
    description:
      'The kinds to fan out over. Default `process`, `workspace`, `jj-workspace`, `run`, `artifact`, `owned`, and `worker-run` where the fleet coordinator runs.',
  }),
  /** Grace period: a leftover younger than this many days is left alone. Default 7. */
  olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: 'Grace period: a leftover younger than this many days is left alone. Default 7.',
  }),
  /** Answer the last scan while it is fresh, instead of scanning again each time the panel opens. Default off. */
  autoScan: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Answer the last scan while it is fresh, instead of scanning again each time the Leftovers panel opens. Default off.',
  }),
  /** How long a scan stays fresh with auto-scan on. Default 60. */
  autoScanIntervalMinutes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: 'How many minutes a scan stays fresh while auto-scan is on. Default 60.',
  }),
})

/**
 * `leftovers.list` / `leftovers.remove` (`notre leftovers`): orphaned processes, thread workspaces whose thread is archived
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
    manifest: {
      tags: ['storage', 'observability'],
      area: 'data',
      capabilities: {
        operations: ['leftovers.list', 'leftovers.preview', 'leftovers.inspect', 'leftovers.land', 'leftovers.abandon', 'leftovers.rescue', 'leftovers.remove'],
        permissions: ['fs'],
      },
    },
    // Imported with the config Schema only; the plugin module loads when the entry is enabled.
    load: async config => {
      const [{ leftoversPlugin, leftoverKinds }, { leftoversExposureEntries }] = await Promise.all([
        loadPlugin('@notrecode/leftovers'),
        import('@notrecode/leftovers/exposures'),
      ])
      const exposures = exposeTools({ name: 'leftovers', entries: leftoversExposureEntries })
      return [
        definePlugin({
          id: 'leftovers',
          version: '0.1.0',
          operations: leftoversPlugin(config).operations ?? [],
          setup: Effect.gen(function* () {
            const active = yield* (yield* PluginControl).active

            // Only the fleet coordinator lists `worker-run`, and only a server with fleet enabled hosts it: without it the
            // default kind would answer `unavailable` on every installation, a row nobody can act on.
            const kinds = config.kinds ?? leftoverKinds.filter(kind => kind !== 'worker-run' || active.base.includes('fleet'))
            const plugin = leftoversPlugin({ ...config, kinds })
            return [
              ...(yield* plugin.setup),
              // `tools.exposed` belongs to the mcp built-in. The Settings section is the plugin's own: it is an Effect UI
              // island defined on its `./ui/leftovers` export, so no `ui/` folder is served and the layout contributes
              // nothing here.
              ...(active.builtin.includes('mcp') ? [exposures] : []),
            ]
          }),
        }),
      ]
    },
  })
