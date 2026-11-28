import { definePlugin, type Plugin } from '@maocode/kernel'
import type { ChildProcessSpawner } from 'effect/process'
import { Effect } from 'effect'
import type { RuntimeServices } from './builtins.ts'
import type { ComputeSettings } from './config.ts'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const without = <T extends { readonly enabled?: boolean | undefined }>(settings: T) => {
  const { enabled: _enabled, ...rest } = settings
  return rest
}

/**
 * `fleet.compute` as hosted plugins: the compute plugin plus each adapter its settings enable, imported only then so a
 * default boot never evaluates them. Lives beside the fleet coordinator (server profile), whose operations it calls.
 */
export const loadComputePlugins = Effect.fn('runtime compute plugins')(function* (settings: ComputeSettings) {
  const compute = yield* Effect.promise(() => loadPlugin('@maocode/compute'))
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
    const local = yield* Effect.promise(() => loadPlugin('@maocode/compute-local'))
    plugins.push(local.localComputePlugin(without(settings.local ?? {})))
  }
  if (settings.ssh?.enabled === true) {
    const ssh = yield* Effect.promise(() => loadPlugin('@maocode/compute-ssh'))
    plugins.push(ssh.sshComputePlugin(without(settings.ssh)))
  }
  if (settings.docker?.enabled === true) {
    const docker = yield* Effect.promise(() => loadPlugin('@maocode/compute-docker'))
    plugins.push(docker.dockerComputePlugin(without(settings.docker)))
  }
  if (settings.hetzner?.enabled === true) {
    const { hetznerComputePlugin } = yield* Effect.promise(() => loadPlugin('@maocode/compute-hetzner'))
    const options = without(settings.hetzner)
    // The API token stays a `secret:ALIAS` resolved here, per call, by the runtime's Secrets.
    plugins.push(
      definePlugin({
        id: 'compute-hetzner',
        version: '1.0.0',
        setup: Effect.gen(function* () {
          const secrets = yield* Secrets
          return yield* hetznerComputePlugin({ ...options, resolveSecret: ref => secrets.resolve(ref) }).setup
        }),
      }),
    )
  }
  if (settings.boatdev?.enabled === true) plugins.push((yield* Effect.promise(() => loadPlugin('@maocode/compute-boatdev'))).boatdevComputePlugin())
  const expose = [...compute.computeClientOperationIds]
  if (settings.microvm?.enabled === true) {
    const microvm = yield* Effect.promise(() => loadPlugin('@maocode/compute-microvm'))
    plugins.push(microvm.microvmComputePlugin(without(settings.microvm)))
    expose.push(microvm.microvmProbe.id)
  }
  return { plugins, ids: plugins.map(plugin => plugin.id), expose }
})
