import { notConfigured, registerAdapter } from '@maocode/compute/adapter'
import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'

/**
 * Provider `firecracker`: microVMs on a Linux host with KVM. A documented stub: it needs the `firecracker` binary, a
 * guest kernel, a root filesystem with the worker and a tap network on that host, none of which this repository builds
 * yet. Listed as not configured; every provision fails with `ComputeNotConfigured` and this hint.
 */
export const firecrackerComputePlugin = () =>
  definePlugin({
    id: 'compute-firecracker',
    version: '0.1.0',
    setup: Effect.succeed(
      registerAdapter(
        notConfigured({
          provider: 'firecracker',
          description: 'Firecracker microVMs on a KVM host (stub: no guest image or jailer setup yet).',
          configured: false,
          hint: 'Not implemented: it needs a KVM Linux host with firecracker, a guest kernel and a rootfs carrying the worker. Meanwhile use compute-ssh to that host or compute-docker.',
          costMicrosPerHour: 0,
          supports: [],
        }),
      ),
    ),
  })
