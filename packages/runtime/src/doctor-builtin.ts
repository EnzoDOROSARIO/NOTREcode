import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

const DoctorSettings = Schema.Struct({
  toolchainUpgrade: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "Let `mao toolchain upgrade <tool> --apply` run the package manager step it previews (never sudo, never a shell). Default false: it only previews, because the step changes this machine's own tools.",
  }),
})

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
    config: DoctorSettings,
    manifest: {
      tags: ['observability'],
      area: 'advanced',
      capabilities: { operations: ['installation.doctor', 'toolchain.*'], permissions: ['fs', 'process'] },
    },
    load: async settings => [
      (await import('./doctor-plugin.ts')).doctorPlugin,
      (await import('./toolchain-plugin.ts')).toolchainPlugin({ upgrades: settings.toolchainUpgrade ?? false }),
    ],
  })
