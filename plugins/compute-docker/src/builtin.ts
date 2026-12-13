import { DockerComputeOptions } from './options.ts'

/** The `compute-docker` built-in entry, as data: provider `docker`, fleet workers in containers on this machine. */
export const computeDockerBuiltin = {
  id: 'compute-docker',
  description: 'Compute provider `docker`: a fleet worker in a container per machine.',
  enabledByDefault: false,
  profiles: ['server'] as const,
  config: DockerComputeOptions,
  manifest: {
    tags: ['remote'] as const,
    area: 'advanced' as const,
    name: 'Docker compute',
    requires: { plugins: ['compute'] },
    capabilities: { operations: [], permissions: ['process'] as const },
  },
  load: async (config: DockerComputeOptions) => {
    const { dockerComputePlugin } = await import('@notrecode/compute-docker')
    return [dockerComputePlugin(config)]
  },
}
