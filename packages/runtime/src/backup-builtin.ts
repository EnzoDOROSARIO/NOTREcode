import { definePlugin } from '@notrecode/kernel'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { RuntimeConfig } from './config.ts'
import { PluginControl } from './plugin-control.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * Backup and restore of a whole installation (`installation.backup`, `installation.restorePreview`,
 * `installation.restore`). On by default: it costs nothing until called, and its module is imported only when enabled.
 * The feature is `plugins/backup`; this entry only reads the installation's own paths and hands them over, because a
 * plugin imports no runtime service.
 */
export const backupBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'backup',
    description: 'Back up the installation (database, config, plugins, lockfile, trust, optionally artifacts) to one archive, and restore it.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { tags: ['storage'], area: 'data', capabilities: { operations: ['installation.backup', 'installation.restore*'], permissions: ['fs'] } },
    load: async () => {
      const backup = await loadPlugin('@notrecode/backup')
      return [
        definePlugin({
          id: 'backup',
          version: '0.1.0',
          operations: backup.backupOperations,
          setup: Effect.gen(function* () {
            const config = yield* RuntimeConfig
            const active = yield* (yield* PluginControl).active
            return yield* backup.backupPlugin({
              home: config.home,
              dataDir: config.dataDir,
              sqlite: config.sqlite,
              // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
              expose: active.builtin.includes('mcp'),
            }).setup
          }),
        }),
      ]
    },
  })
