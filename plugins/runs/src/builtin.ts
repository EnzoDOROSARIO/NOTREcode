import { definePlugin } from '@notrecode/kernel/plugin'
import { Secrets } from '@notrecode/runtime-contracts/secrets'
import { ConfigStore } from '@notrecode/runtime-contracts/services'
import { Effect } from 'effect'
import { RunsConfig, runsOptionsOf } from './settings.ts'

/** The `runs` built-in entry, as data (the runtime builds the registry entry from it, `distribution-entries.ts`). */
export const runsBuiltin = {
  id: 'runs',
  description: 'Durable runs: journal, approvals, pins, recovery at boot.',
  enabledByDefault: true,
  config: RunsConfig,
  manifest: { tags: ['agents'] as const, area: 'models' as const },
  // Imported lazily: the run engine and its XState machine stay out of the CLI's shared chunk.
  load: async (config: RunsConfig) => {
    const [{ runsPlugin }, { elsewhereProbeJobs }] = await Promise.all([import('./runs-plugin.ts'), import('./elsewhere-server.ts')])
    const options = runsOptionsOf(config)
    // Built once for its metadata: the run engine only exists inside a setup, which is where the probe's stores are.
    const built = runsPlugin(options)
    return [
      definePlugin({
        id: built.id,
        version: built.version,
        operations: built.operations ?? [],
        setup: Effect.gen(function* () {
          // `runs.elsewhere` probes with the installation's own paired-server and enrolled-machine tokens: the jobs read
          // installation-scope records only, so no caller and no project can redirect one.
          const probes = { jobs: elsewhereProbeJobs({ store: yield* ConfigStore, secrets: yield* Secrets }) }
          return yield* runsPlugin({ ...options, probes }).setup
        }),
      }),
    ]
  },
}
