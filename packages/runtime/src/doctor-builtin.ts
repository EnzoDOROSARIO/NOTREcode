import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * `installation.doctor` (`mao doctor`): the installation's health checks with a recovery hint on every warning, and the
 * `toolchain.*` operations behind its `tools` check. On by default: it costs nothing until called, and its modules are
 * imported only when enabled.
 */
export const doctorBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'doctor',
    description:
      'Check the installation and say how to fix each problem: home, database, config, plugins, trust, last known good build, AI accounts, background failures, database size, developer tools.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { tags: ['observability'], area: 'advanced', capabilities: { operations: ['installation.doctor', 'toolchain.*'], permissions: ['fs'] } },
    load: async () => [(await import('./doctor-plugin.ts')).doctorPlugin, (await import('./toolchain-plugin.ts')).toolchainPlugin],
  })
