import { LocalComputeSettings } from './options.ts'

/** The `compute-local` built-in entry, as data: provider `local`, fleet workers as processes on this machine. */
export const computeLocalBuiltin = {
  id: 'compute-local',
  description: 'Compute provider `local`: a fleet worker process on this machine per machine, for tests and a single-machine setup.',
  enabledByDefault: false,
  profiles: ['server'] as const,
  config: LocalComputeSettings,
  manifest: {
    tags: ['remote'] as const,
    area: 'advanced' as const,
    name: 'Local compute',
    requires: { plugins: ['compute'] },
    capabilities: { operations: [], permissions: ['process', 'fs'] as const },
  },
  load: async (config: LocalComputeSettings) => {
    const { localComputePlugin } = await import('@notrecode/compute-local')
    return [localComputePlugin(config)]
  },
}
