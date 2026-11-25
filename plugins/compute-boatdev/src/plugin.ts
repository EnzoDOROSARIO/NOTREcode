import { notConfigured, registerAdapter } from '@maocode/compute/adapter'
import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'

/**
 * Provider `boatdev`: boat.dev-style hosted microVMs. A documented stub: no public provisioning API was targeted when
 * this was written, so the provider is listed (`compute.providers`) as not configured and every provision fails with
 * `ComputeNotConfigured` and this hint. Implementing it is filling `ComputeAdapter` (create a VM from an image with the
 * worker, start it with the token in its environment, delete it) against the vendor's API; see plugins/compute README.
 */
export const boatdevComputePlugin = () =>
  definePlugin({
    id: 'compute-boatdev',
    version: '0.1.0',
    setup: Effect.succeed(
      registerAdapter(
        notConfigured({
          provider: 'boatdev',
          description: 'boat.dev-style hosted microVMs (stub: no API client yet).',
          configured: false,
          hint: 'Not implemented: no boat.dev API client exists yet. Use compute-ssh against a VM you created there, or compute-docker; the adapter contract is in plugins/compute/README.md.',
          costMicrosPerHour: 0,
          supports: [],
        }),
      ),
    ),
  })
