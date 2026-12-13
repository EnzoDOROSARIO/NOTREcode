import { SshComputeOptions } from './options.ts'

/** The `compute-ssh` built-in entry, as data: provider `ssh`, fleet workers started on hosts you reach over ssh. */
export const computeSshBuiltin = {
  id: 'compute-ssh',
  description: 'Compute provider `ssh`: starts a fleet worker on a host you own over ssh, one directory per machine.',
  enabledByDefault: false,
  profiles: ['server'] as const,
  config: SshComputeOptions,
  manifest: {
    tags: ['remote'] as const,
    area: 'advanced' as const,
    name: 'SSH compute',
    requires: { plugins: ['compute'] },
    capabilities: { operations: [], permissions: ['process', 'net'] as const },
  },
  load: async (config: SshComputeOptions) => {
    const { sshComputePlugin } = await import('@notrecode/compute-ssh')
    return [sshComputePlugin(config)]
  },
}
