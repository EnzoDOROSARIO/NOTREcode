import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * Backup and restore of a whole installation (`installation.backup`, `installation.restorePreview`,
 * `installation.restore`). On by default: it costs nothing until called, and its module is imported only when enabled.
 */
export const backupBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'backup',
    description: 'Back up the installation (database, config, plugins, lockfile, trust, optionally artifacts) to one archive, and restore it.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { tags: ['storage'], area: 'data', capabilities: { operations: ['installation.backup', 'installation.restore*'], permissions: ['fs'] } },
    load: async () => [(await import('./backup-plugin.ts')).backupPlugin],
  })
