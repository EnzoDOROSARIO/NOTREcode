import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * `installation.doctor` (`mao doctor`): the installation's health checks with a recovery hint on every warning. On by
 * default: it costs nothing until called, and its module is imported only when enabled.
 */
export const doctorBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'doctor',
    description:
      'Check the installation and say how to fix each problem: home, database, config, plugins, trust, last known good build, AI accounts, background failures, database size.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { tags: ['observability'], area: 'advanced', capabilities: { operations: ['installation.doctor'], permissions: ['fs'] } },
    load: async () => [(await import('./doctor-plugin.ts')).doctorPlugin],
  })
