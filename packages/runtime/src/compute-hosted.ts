import type { Plugin } from '@maocode/kernel'
import type { ChildProcessSpawner } from 'effect/process'
import { Effect } from 'effect'
import type { RuntimeServices } from './builtins.ts'
import type { ComputeSettings } from './config.ts'

const without = <T extends { readonly enabled?: boolean | undefined }>(settings: T) => {
  const { enabled: _enabled, ...rest } = settings
  return rest
}

/**
 * `fleet.compute` as hosted plugins: the compute plugin plus each adapter its settings enable, imported only then so a
 * default boot never evaluates them. Lives beside the fleet coordinator (server profile), whose operations it calls.
 */
export const loadComputePlugins = Effect.fn('runtime compute plugins')(function* (settings: ComputeSettings) {
  const compute = yield* Effect.promise(() => import('@maocode/compute'))
  const plugins: Array<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>> = [
    compute.computePlugin({
      idleTtlMs: settings.idleTtlMs,
      idleCheckMs: settings.idleCheckMs,
      enrollTimeoutMs: settings.enrollTimeoutMs,
      drainTimeoutMs: settings.drainTimeoutMs,
      onDemand: settings.onDemand,
    }),
  ]
  if (settings.local?.enabled !== false) {
    const local = yield* Effect.promise(() => import('@maocode/compute-local'))
    plugins.push(local.localComputePlugin(without(settings.local ?? {})))
  }
  if (settings.ssh?.enabled === true) {
    const ssh = yield* Effect.promise(() => import('@maocode/compute-ssh'))
    plugins.push(ssh.sshComputePlugin(without(settings.ssh)))
  }
  if (settings.docker?.enabled === true) {
    const docker = yield* Effect.promise(() => import('@maocode/compute-docker'))
    plugins.push(docker.dockerComputePlugin(without(settings.docker)))
  }
  if (settings.boatdev?.enabled === true) plugins.push((yield* Effect.promise(() => import('@maocode/compute-boatdev'))).boatdevComputePlugin())
  if (settings.firecracker?.enabled === true) plugins.push((yield* Effect.promise(() => import('@maocode/compute-firecracker'))).firecrackerComputePlugin())
  return { plugins, ids: plugins.map(plugin => plugin.id), expose: compute.computeClientOperationIds }
})
