import { definePlugin, type Plugin } from '@maocode/kernel'
import type { ChildProcessSpawner } from 'effect/process'
import { Effect, Option } from 'effect'
import type { RuntimeServices } from './builtins.ts'
import type { ComputeSettings } from './config.ts'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'
import { loadPluginEffect, type PluginPackageMissing } from './plugin-load.ts'

const without = <T extends { readonly enabled?: boolean | undefined }>(settings: T) => {
  const { enabled: _enabled, ...rest } = settings
  return rest
}

/**
 * A compute package the installation does not have turns off what needs it instead of failing the boot: `fleet.compute`
 * is a setting, and a boot that dies on one missing adapter takes every other built-in down with it. The warning names
 * the package and its one recovery path.
 */
const optionalPackage = <A>(name: string, load: Effect.Effect<A, PluginPackageMissing>) =>
  load.pipe(
    Effect.map(Option.some),
    Effect.catchTag('PluginPackageMissing', error => Effect.logWarning(`${name} stays off: ${error.message}. ${error.hint}`).pipe(Effect.as(Option.none<A>()))),
  )

/**
 * `fleet.compute` as hosted plugins: the compute plugin plus each adapter its settings enable, imported only then so a
 * default boot never evaluates them. Lives beside the fleet coordinator (server profile), whose operations it calls.
 */
export const loadComputePlugins = Effect.fn('runtime compute plugins')(function* (settings: ComputeSettings) {
  const compute = yield* optionalPackage(
    'compute',
    loadPluginEffect('@maocode/compute', () => loadPlugin('@maocode/compute')),
  )
  // Without the compute plugin there is nothing to host an adapter on: the whole `fleet.compute` block stays off.
  if (Option.isNone(compute)) return { plugins: [], ids: [], expose: [] }
  const plugins: Array<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>> = [
    compute.value.computePlugin({
      idleTtlMs: settings.idleTtlMs,
      idleCheckMs: settings.idleCheckMs,
      enrollTimeoutMs: settings.enrollTimeoutMs,
      drainTimeoutMs: settings.drainTimeoutMs,
      onDemand: settings.onDemand,
    }),
  ]
  if (settings.local?.enabled !== false) {
    const local = yield* optionalPackage(
      'compute-local',
      loadPluginEffect('@maocode/compute-local', () => loadPlugin('@maocode/compute-local')),
    )
    if (Option.isSome(local)) plugins.push(local.value.localComputePlugin(without(settings.local ?? {})))
  }
  if (settings.ssh?.enabled === true) {
    const ssh = yield* optionalPackage(
      'compute-ssh',
      loadPluginEffect('@maocode/compute-ssh', () => loadPlugin('@maocode/compute-ssh')),
    )
    if (Option.isSome(ssh)) plugins.push(ssh.value.sshComputePlugin(without(settings.ssh)))
  }
  if (settings.docker?.enabled === true) {
    const docker = yield* optionalPackage(
      'compute-docker',
      loadPluginEffect('@maocode/compute-docker', () => loadPlugin('@maocode/compute-docker')),
    )
    if (Option.isSome(docker)) plugins.push(docker.value.dockerComputePlugin(without(settings.docker)))
  }
  if (settings.hetzner?.enabled === true) {
    const hetzner = yield* optionalPackage(
      'compute-hetzner',
      loadPluginEffect('@maocode/compute-hetzner', () => loadPlugin('@maocode/compute-hetzner')),
    )
    if (Option.isSome(hetzner)) {
      const options = without(settings.hetzner)
      const hetznerComputePlugin = hetzner.value.hetznerComputePlugin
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
  }
  if (settings.boatdev?.enabled === true) {
    const boatdev = yield* optionalPackage(
      'compute-boatdev',
      loadPluginEffect('@maocode/compute-boatdev', () => loadPlugin('@maocode/compute-boatdev')),
    )
    if (Option.isSome(boatdev)) plugins.push(boatdev.value.boatdevComputePlugin())
  }
  const expose = [...compute.value.computeClientOperationIds]
  if (settings.microvm?.enabled === true) {
    const microvm = yield* optionalPackage(
      'compute-microvm',
      loadPluginEffect('@maocode/compute-microvm', () => loadPlugin('@maocode/compute-microvm')),
    )
    if (Option.isSome(microvm)) {
      plugins.push(microvm.value.microvmComputePlugin(without(settings.microvm)))
      expose.push(microvm.value.microvmProbe.id)
    }
  }
  if (settings.microvmCloud?.enabled === true) {
    const cloud = yield* optionalPackage(
      'compute-microvm',
      loadPluginEffect('@maocode/compute-microvm', () => loadPlugin('@maocode/compute-microvm')),
    )
    if (Option.isSome(cloud)) {
      const options = without(settings.microvmCloud)
      const microvmCloudPlugin = cloud.value.microvmCloudPlugin
      // The cloud API key stays a `secret:ALIAS` resolved here, per call, by the runtime's Secrets.
      plugins.push(
        definePlugin({
          id: 'compute-microvm-cloud',
          version: '0.1.0',
          setup: Effect.gen(function* () {
            const secrets = yield* Secrets
            return yield* microvmCloudPlugin({ ...options, resolveSecret: ref => secrets.resolve(ref) }).setup
          }),
        }),
      )
    }
  }
  return { plugins, ids: plugins.map(plugin => plugin.id), expose }
})
