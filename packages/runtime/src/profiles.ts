import { definePlugin, Kernel, layer as kernelLayer, type Plugin } from '@maocode/kernel'
import { decisionRing, sqlUsageStore } from '@maocode/observability'
import { recoverRuns, type RecoveryReport, runsRecover } from '@maocode/runs'
import type { PluginHostOptions } from '@maocode/plugin-host'
import type { RunningServer } from '@maocode/transport'
import { Clock, Context, Effect, Fiber, FileSystem, Layer, Option, Ref } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import { type BuiltinPlugin, builtinPlugins, resolveBuiltins, type RuntimeServices } from './builtins.ts'
import { loadConfig, type MaocodeConfig, type PluginLoad, RuntimeConfig } from './config.ts'
import { FederationMount, makeFederationMount } from './federation-mount.ts'
import { withLocalParticipant } from './participant.ts'
import { type Profile, type RuntimeInfo, runtimePlugin } from './runtime-plugin.ts'
import { layerEnvSecrets } from './secrets.ts'

interface HostedExtras {
  /** Built-in ids to list in `runtime.info`, in load order. */
  readonly ids: ReadonlyArray<string>
  /** Plugins the runtime hosts on top of its built-ins; they need nothing beyond the entry's platform services. */
  readonly plugins: ReadonlyArray<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>>
  /** Operation ids a hosted plugin serves, added to the transport exposure (fleet's coordinator). */
  readonly expose: ReadonlyArray<string>
}

const federationUrl = (config: MaocodeConfig) => config.federation.publicUrl ?? `http://${config.server.host}:${config.server.port}`

type FederationModule = typeof import('@maocode/federation')
type FederationNodeModule = typeof import('@maocode/federation/node')
type FleetModule = typeof import('@maocode/fleet')

/**
 * Federation as a runtime built-in: ensure the installation identity (created on first boot), load the plugin, and
 * register the peer-facing app so the server profile mounts it beside the transport. The identity lives exactly as long
 * as the runtime's generation, like every other plugin resource.
 */
const hostedFederation = (federation: FederationModule, node: FederationNodeModule, url: string) =>
  definePlugin({
    id: federation.federationPlugin.id,
    version: federation.federationPlugin.version,
    operations: federation.federationPlugin.operations ?? [],
    setup: Effect.gen(function* () {
      const services = yield* Layer.build(node.layerFederatedInstallation({ url }))
      const contributions = yield* Effect.provideContext(federation.federationPlugin.setup, services)
      const installation = Context.get(services, federation.LocalInstallation)
      const identities = Context.get(services, federation.KeyIdentities)
      const events = Context.get(services, federation.FederationEvents)
      const mount = yield* FederationMount
      yield* Ref.set(
        mount,
        Option.some(kernel => federation.makeFederationApp({ kernel, identities, installation: installation.identity, events })),
      )
      return contributions
    }),
  })

/**
 * The optional built-ins, imported only when config enables them: the fleet coordinator (server profile only) and the
 * federation identity plus peer-facing app. Keeping the imports dynamic is what keeps a default boot free of them.
 */
const loadHostedExtras = Effect.fn('runtime hosted extras')(function* (options: { readonly profile: Profile; readonly config: MaocodeConfig }) {
  const plugins: Array<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>> = []
  const ids: Array<string> = []
  const expose: Array<string> = []

  if (options.profile === 'server' && options.config.fleet.enabled) {
    const fleet: FleetModule = yield* Effect.promise(() => import('@maocode/fleet'))
    const settings = options.config.fleet
    plugins.push(fleet.hostedFleetPlugin({ listen: settings.listen, leaseTtlMs: settings.leaseTtlMs, heartbeatMs: settings.heartbeatMs }))
    ids.push('fleet')
    expose.push(...fleet.fleetOperationIds)
  }

  if (options.config.federation.enabled) {
    const federation: FederationModule = yield* Effect.promise(() => import('@maocode/federation'))
    const node: FederationNodeModule = yield* Effect.promise(() => import('@maocode/federation/node'))
    plugins.push(hostedFederation(federation, node, federationUrl(options.config)))
    ids.push('federation')
  }

  return { ids, plugins, expose } satisfies HostedExtras
})

export interface ProfileOptions {
  /** The project directory whose `.maocode/` is read. Default: the current directory. `null`: no project. */
  readonly project?: string | null
  /** The built-in list. Default `builtinPlugins`; extend it to add a built-in. */
  readonly builtins?: ReadonlyArray<BuiltinPlugin>
  /** Plugins an entry point adds to the base set (an app's run kinds, a test's fixtures). They never hot-reload. */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  /** Overrides `plugins.load`: a one-shot CLI command passes `off`, so the plugin host is never imported. */
  readonly pluginLoad?: PluginLoad
  /** Overrides `server.host` / `server.port` for this process (the server profile and `mao serve --port` use it). */
  readonly server?: { readonly host?: string; readonly port?: number }
  /** The SQLite driver. Default: `@maocode/storage-sqlite/node`, imported on demand so a Bun entry never loads it. */
  readonly sqlite?: (filename: string) => Layer.Layer<SqlClient.SqlClient, unknown>
}

export interface RuntimeShape {
  readonly profile: Profile
  readonly config: MaocodeConfig
  readonly info: Effect.Effect<RuntimeInfo>
  /** The boot recovery (`runs.recover`, forked at boot): waits for it. `None` when the runs plugin is off or in a worker. */
  readonly recovery: Effect.Effect<Option.Option<RecoveryReport>, unknown>
  readonly server: Option.Option<RunningServer>
}

export class Runtime extends Context.Service<Runtime, RuntimeShape>()('maocode/runtime/Runtime') {}

const nodeSqlite = (filename: string) =>
  Layer.unwrap(
    Effect.map(
      Effect.promise(() => import('@maocode/storage-sqlite/node')),
      driver => driver.node({ filename }),
    ),
  )

/** The composition root behind `local`, `server` and `worker`. */
export const runtimeLayer = (profile: Profile, options: ProfileOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const started = yield* Clock.currentTimeMillis
      const loaded = yield* loadConfig({ project: options.project })
      // A worker serves what its coordinator pins; it never picks up plugin files on its own.
      const load: PluginLoad = profile === 'worker' ? 'off' : (options.pluginLoad ?? loaded.plugins.load)
      // Only the project directory is optional: creating `.maocode/plugins` in every repository opened would litter them.
      const projectSource = loaded.plugins.sources.find(source => source.name === 'project')
      const keepProject = projectSource !== undefined && (yield* fs.exists(projectSource.directory))
      const config: MaocodeConfig = {
        ...loaded,
        server: {
          ...loaded.server,
          ...(options.server?.host === undefined ? {} : { host: options.server.host }),
          ...(options.server?.port === undefined ? {} : { port: options.server.port }),
        },
        plugins: { ...loaded.plugins, load, sources: loaded.plugins.sources.filter(source => source.name !== 'project' || keepProject) },
      }
      const builtins = yield* resolveBuiltins({ builtins: options.builtins ?? builtinPlugins, config })
      const hosted = yield* loadHostedExtras({ profile, config })
      const federationMount = yield* makeFederationMount
      yield* fs.makeDirectory(config.dataDir, { recursive: true })
      const info = yield* Ref.make<RuntimeInfo>({
        profile,
        home: config.home,
        project: config.project,
        participant: config.participant,
        sqlite: config.sqlite,
        plugins: { load, sources: load === 'off' ? [] : config.plugins.sources, builtin: [...builtins.ids, ...hosted.ids] },
        approvals: config.approvals.mode,
        bootMillis: null,
        server: null,
      })
      const base: ReadonlyArray<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>> = [
        runtimePlugin(info),
        ...builtins.plugins,
        ...hosted.plugins,
        ...(options.plugins ?? []),
      ]

      // Storage is provided to the kernel layer, so one connection lives exactly as long as the runtime.
      const storage = (options.sqlite ?? nodeSqlite)(config.sqlite)
      const services = Layer.mergeAll(
        Layer.succeed(RuntimeConfig, config),
        layerEnvSecrets({ mapping: config.secrets }),
        decisionRing(),
        sqlUsageStore,
        Layer.succeed(FederationMount, federationMount),
      ).pipe(Layer.provideMerge(storage))
      const kernel = kernelLayer(base).pipe(Layer.provideMerge(services))

      const boot = Effect.gen(function* () {
        const shape = yield* Kernel
        const factory = Option.getOrUndefined(yield* Ref.get(federationMount))
        const federation = factory === undefined ? undefined : factory(shape)
        if (load !== 'off') {
          const { makePluginHost } = yield* Effect.promise(() => import('@maocode/plugin-host'))
          const hostOptions: PluginHostOptions = { kernel: shape, base, sources: config.plugins.sources, historyDirectory: config.plugins.historyDirectory }
          const probation = config.plugins.probation
          const host = yield* makePluginHost(
            probation === null
              ? hostOptions
              : { ...hostOptions, probation: { window: `${probation.windowSeconds} seconds`, maxDefects: probation.maxDefects } },
          ).pipe(Effect.provide(Digest.layerWebCrypto))
          const outcome = yield* host.reload
          if (outcome._tag === 'Kept')
            yield* Effect.logWarning(`plugin files were not loaded: ${outcome.reason}. Fix the plugin file, or inspect plugins.history and use plugins.revert.`)
          if (load === 'watch') yield* Effect.forkScoped(host.watch)
        }
        // After the first plugin load: runs pinned on hot plugins resume on the same plan identity.
        const operations = yield* shape.operations
        const recover = profile !== 'worker' && operations.some(operation => operation.id === runsRecover.id)
        const recovery = recover
          ? yield* Effect.forkScoped(
              recoverRuns().pipe(
                Effect.tapCause(cause => Effect.logWarning('boot recovery of runs failed; call runs.recover again or inspect runs.list', cause)),
              ),
            )
          : undefined
        const server: Option.Option<RunningServer> =
          profile === 'server'
            ? Option.some(
                yield* Effect.flatMap(
                  Effect.promise(() => import('./server.ts')),
                  module =>
                    module.startServer({
                      config,
                      kernel: shape,
                      extraExpose: hosted.expose,
                      mounts: federation === undefined ? [] : [{ prefix: '/federation/', app: federation }],
                    }),
                ),
              )
            : Option.none()
        const bootMillis = (yield* Clock.currentTimeMillis) - started
        yield* Ref.update(info, current => ({ ...current, bootMillis, server: Option.getOrNull(server) }))
        const runtime: RuntimeShape = {
          profile,
          config,
          info: Ref.get(info),
          recovery: recovery === undefined ? Effect.succeedNone : Effect.map(Fiber.join(recovery), Option.some),
          server,
        }
        return runtime
      }).pipe(Effect.withSpan('runtime boot', { attributes: { profile } }))

      // Boot work (`runs.recover`, the first plugin load, the server) runs as the configured identity, so a recovery's
      // provenance is the installation's participant rather than the kernel's `local` default.
      const booted = boot.pipe(withLocalParticipant({ participant: config.participant, project: config.project }))
      return Layer.effect(Runtime, booted).pipe(Layer.provideMerge(kernel))
    }),
  )
