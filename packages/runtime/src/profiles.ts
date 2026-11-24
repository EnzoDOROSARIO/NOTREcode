import { definePlugin, type GenerationInfo, Kernel, layer as kernelLayer, type Plugin } from '@maocode/kernel'
import { sqlDecisionRing, sqlUsageStore } from '@maocode/observability'
import { recoverRuns, type RecoveryReport, runsRecover } from '@maocode/runs'
import type { PluginHost, PluginHostOptions, PluginSource } from '@maocode/plugin-host'
import type { RunningServer } from '@maocode/transport'
import { Clock, Context, Effect, Fiber, FileSystem, Layer, Option, Path, Ref, Semaphore } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import { type BuiltinPlugin, builtinPlugins, resolveBuiltins, type RuntimeServices } from './builtins.ts'
import { mcpEndpoint } from './mcp-endpoint.ts'
import { loadConfig, loadInstallation, type MaocodeConfig, type PluginLoad, RuntimeConfig, runtimePaths } from './config.ts'
import { FederationMount, makeFederationMount } from './federation-mount.ts'
import { withLocalParticipant } from './participant.ts'
import { type ActivePlugins, PluginApplyFailed, PluginControl, type PluginControlShape } from './plugin-control.ts'
import { type Profile, type RuntimeInfo, runtimePlugin } from './runtime-plugin.ts'
import { layerEnvSecrets } from './secrets.ts'
import { makeProjectTrust, type TrustChange, type TrustInfo, type TrustReport, TrustStore } from './trust.ts'

interface HostedExtras {
  /** Built-in ids to list in `runtime.info`, in load order. */
  readonly ids: ReadonlyArray<string>
  /** Plugins the runtime hosts on top of its built-ins; they need nothing beyond the entry's platform services. */
  readonly plugins: ReadonlyArray<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>>
  /** Operation ids a hosted plugin serves, added to the transport exposure (fleet's coordinator). */
  readonly expose: ReadonlyArray<string>
}

const federationUrl = (config: MaocodeConfig) => config.federation.publicUrl ?? `http://${config.server.host}:${config.server.port}`

const trustInfoOf = (report: TrustReport): TrustInfo => ({
  project: report.project,
  status: report.status,
  source: report.source,
  fingerprint: report.fingerprint,
  hint: report.hint,
})

/** The plugin sources a project contributes: `.maocode/plugins` plus the directories its config declares, when they exist. */
const projectSourcesOf = (report: TrustReport): ReadonlyArray<PluginSource> =>
  report.loads.directories.filter(directory => directory.exists).map(directory => ({ name: directory.name, directory: directory.directory }))

const dedupeSources = (sources: ReadonlyArray<PluginSource>) =>
  sources.filter((source, index) => sources.findIndex(other => other.directory === source.directory) === index)

const isInstalledSource = (source: PluginSource) => source.name.startsWith('installed-')

/**
 * Installation sources, then the installed plugins the merged config enables (a trusted project may disable one), then
 * the project's own directories.
 */
const candidateSources = (options: {
  readonly merged: MaocodeConfig
  readonly installation: MaocodeConfig
  readonly projectSources: ReadonlyArray<PluginSource>
}) =>
  dedupeSources([
    ...options.installation.plugins.sources.filter(source => !isInstalledSource(source)),
    ...options.merged.plugins.sources.filter(isInstalledSource),
    ...options.projectSources,
  ])

const installedIdsOf = (sources: ReadonlyArray<PluginSource>) => sources.filter(isInstalledSource).map(source => source.name.slice('installed-'.length))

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
      const path = yield* Path.Path
      const started = yield* Clock.currentTimeMillis
      const paths = yield* runtimePaths({ project: options.project })
      const installation = yield* loadInstallation({ home: paths.home })
      // Trust is decided before the project file is read: an untrusted repository cannot even make boot fail through it.
      const trust = yield* makeProjectTrust({
        home: paths.home,
        policy: { default: installation.value.trust?.default ?? 'ask', reaskOnChange: installation.value.trust?.reaskOnChange ?? true },
      }).pipe(Effect.provide(Digest.layerWebCrypto))
      const bootTrust = paths.project === null ? null : yield* trust.status(paths.project)
      const includeProject = bootTrust === null || bootTrust.status === 'trusted'
      const loaded = yield* loadConfig({ project: options.project, installation, includeProject })
      // Project sources are installation sources plus what a (trusted) project contributes; the plugin host gates the latter.
      const installationConfig = yield* loadConfig({ project: null, installation })
      const projectSources = bootTrust === null ? [] : projectSourcesOf(bootTrust)
      const candidates = candidateSources({ merged: loaded, installation: installationConfig, projectSources })
      const trustedNow = bootTrust === null || bootTrust.status === 'trusted'
      const activeSources = trustedNow ? candidates : installationConfig.plugins.sources
      // A worker serves what its coordinator pins; it never picks up plugin files on its own.
      const load: PluginLoad = profile === 'worker' ? 'off' : (options.pluginLoad ?? loaded.plugins.load)
      const config: MaocodeConfig = {
        ...loaded,
        project: paths.project,
        server: {
          ...loaded.server,
          ...(options.server?.host === undefined ? {} : { host: options.server.host }),
          ...(options.server?.port === undefined ? {} : { port: options.server.port }),
        },
        plugins: { ...loaded.plugins, load, sources: load === 'off' ? [] : activeSources },
      }
      const catalog = options.builtins ?? builtinPlugins
      const builtins = yield* resolveBuiltins({ builtins: catalog, config })
      const hosted = yield* loadHostedExtras({ profile, config })
      const federationMount = yield* makeFederationMount
      yield* fs.makeDirectory(config.dataDir, { recursive: true })
      const info = yield* Ref.make<RuntimeInfo>({
        profile,
        home: config.home,
        project: config.project,
        participant: config.participant,
        sqlite: config.sqlite,
        plugins: { load, sources: load === 'off' ? [] : activeSources, builtin: [...builtins.ids, ...hosted.ids] },
        approvals: config.approvals.mode,
        trust: bootTrust === null ? null : trustInfoOf(bootTrust),
        bootMillis: null,
        server: null,
      })
      const ownPlugin = runtimePlugin(info, paths.project)
      const baseOf = (resolved: ReadonlyArray<Plugin<RuntimeServices>>): ReadonlyArray<Plugin<RuntimeServices | ChildProcessSpawner.ChildProcessSpawner>> => [
        ownPlugin,
        ...resolved,
        ...hosted.plugins,
        ...(options.plugins ?? []),
      ]
      const base = baseOf(builtins.plugins)

      // Trust state the plugin host gates on, and the report the running info shows. Both change only through `trust.*`.
      const trustReport = yield* Ref.make<Option.Option<TrustReport>>(Option.fromNullishOr(bootTrust))
      const projectDirectories = yield* Ref.make<ReadonlySet<string>>(new Set(projectSources.map(source => source.directory)))
      const hostRef = yield* Ref.make<Option.Option<PluginHost>>(Option.none())
      const canonicalProject = bootTrust === null ? null : bootTrust.project

      // The plugin manager's view of this composition root; `apply` is bound once the kernel (and host) exist.
      const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const applyRef = yield* Ref.make<Option.Option<Effect.Effect<GenerationInfo, PluginApplyFailed>>>(Option.none())
      const ownIds = [ownPlugin.id, ...hosted.plugins.map(plugin => plugin.id), ...(options.plugins ?? []).map(plugin => plugin.id)]
      const activeRef = yield* Ref.make<ActivePlugins>({
        builtin: builtins.ids,
        members: builtins.members,
        installed: load === 'off' ? [] : installedIdsOf(activeSources),
        base: ownIds,
        hosting: load !== 'off',
      })
      const installedSettings = yield* Ref.make(config.plugins.installed)
      const projectTrusted = Effect.map(Ref.get(trustReport), report => Option.match(report, { onNone: () => true, onSome: each => each.status === 'trusted' }))
      const readConfig = Effect.gen(function* () {
        const trusted = yield* projectTrusted
        const fresh = yield* loadConfig({ project: options.project, includeProject: trusted })
        const freshInstallation = yield* loadConfig({ project: null })
        return { fresh, freshInstallation }
      }).pipe(
        Effect.provideContext(platform),
        Effect.mapError(error =>
          error._tag === 'InvalidConfig'
            ? new PluginApplyFailed({ message: error.message, hint: error.hint })
            : new PluginApplyFailed({
                message: `the config files could not be read: ${error.message}`,
                hint: 'Check MAOCODE_HOME and the permissions of config.json.',
              }),
        ),
      )
      const pluginControl: PluginControlShape = {
        catalog,
        home: paths.home,
        project: paths.project,
        files: { installation: installation.file, project: paths.project === null ? null : path.join(paths.project, '.maocode', 'config.json') },
        projectTrusted,
        read: Effect.map(readConfig, each => ({ ...each.fresh, project: paths.project })),
        active: Ref.get(activeRef),
        settingsOf: id => Effect.map(Ref.get(installedSettings), settings => settings[id]?.config),
        apply: Effect.flatMap(Ref.get(applyRef), bound =>
          Option.match(bound, {
            onNone: () => Effect.fail(new PluginApplyFailed({ message: 'the runtime is still booting', hint: 'Retry once the runtime is up.' })),
            onSome: run => run,
          }),
        ),
      }

      // Storage is provided to the kernel layer, so one connection lives exactly as long as the runtime.
      const storage = (options.sqlite ?? nodeSqlite)(config.sqlite)
      const services = Layer.mergeAll(
        Layer.succeed(RuntimeConfig, config),
        Layer.succeed(TrustStore, trust),
        layerEnvSecrets({ mapping: config.secrets }),
        // Persisted, so `decisions.recent` (and `mao decisions`) also lists what another process recorded.
        sqlDecisionRing(),
        sqlUsageStore,
        Layer.succeed(FederationMount, federationMount),
        Layer.succeed(PluginControl, pluginControl),
      ).pipe(Layer.provideMerge(storage))
      const kernel = kernelLayer(base).pipe(Layer.provideMerge(services))

      const boot = Effect.gen(function* () {
        const shape = yield* Kernel
        const factory = Option.getOrUndefined(yield* Ref.get(federationMount))
        const federation = factory === undefined ? undefined : factory(shape)
        if (load !== 'off') {
          const { makePluginHost } = yield* Effect.promise(() => import('@maocode/plugin-host'))
          const sourceTrust = (source: PluginSource) =>
            Effect.gen(function* () {
              const directories = yield* Ref.get(projectDirectories)
              if (!directories.has(source.directory)) return true
              return Option.exists(yield* Ref.get(trustReport), report => report.status === 'trusted')
            })
          const hostOptions: PluginHostOptions = {
            kernel: shape,
            base,
            sources: candidates,
            sourceTrust,
            historyDirectory: config.plugins.historyDirectory,
          }
          const probation = config.plugins.probation
          const host = yield* makePluginHost(
            probation === null
              ? hostOptions
              : { ...hostOptions, probation: { window: `${probation.windowSeconds} seconds`, maxDefects: probation.maxDefects } },
          ).pipe(Effect.provide(Digest.layerWebCrypto))
          yield* Ref.set(hostRef, Option.some(host))
          const outcome = yield* host.reload
          if (outcome._tag === 'Kept')
            yield* Effect.logWarning(`plugin files were not loaded: ${outcome.reason}. Fix the plugin file, or inspect plugins.history and use plugins.revert.`)
          if (load === 'watch') yield* Effect.forkScoped(host.watch)
        }
        /** Applies a grant or revoke in this process: the project sources load or drop without a restart. */
        const applyTrust = (change: TrustChange) =>
          Effect.gen(function* () {
            if (canonicalProject === null || change.report.project !== canonicalProject) return
            const nextProjectSources = projectSourcesOf(change.report)
            yield* Ref.set(trustReport, Option.some(change.report))
            yield* Ref.set(projectDirectories, new Set(nextProjectSources.map(source => source.directory)))
            const hosting = yield* Ref.get(hostRef)
            if (Option.isSome(hosting)) {
              yield* hosting.value.setSources(dedupeSources([...installationConfig.plugins.sources, ...nextProjectSources]))
              const outcome = yield* hosting.value.refreshSources
              if (outcome._tag === 'Kept')
                yield* Effect.logWarning(
                  `project trust changed, but its plugins were not loaded: ${outcome.reason}. Fix the plugin file, then grant trust again.`,
                )
            }
            const sources = Option.isSome(hosting) ? yield* hosting.value.sources : activeSources
            yield* Ref.update(info, current => ({
              ...current,
              trust: trustInfoOf(change.report),
              plugins: { ...current.plugins, sources: load === 'off' ? [] : sources },
            }))
          })
        yield* trust.setReaction(applyTrust)

        /** Turns the config files into a generation: built-ins re-resolved, installed sources re-listed, one swap. */
        const applyLock = yield* Semaphore.make(1)
        const applyConfig = Effect.gen(function* () {
          const read = yield* readConfig
          const next: MaocodeConfig = { ...read.fresh, project: paths.project, server: config.server, plugins: { ...read.fresh.plugins, load } }
          const resolved = yield* resolveBuiltins({ builtins: catalog, config: next }).pipe(
            Effect.mapError(error => new PluginApplyFailed({ message: error.message, hint: error.hint })),
          )
          const nextBase = baseOf(resolved.plugins)
          const report = Option.getOrNull(yield* Ref.get(trustReport))
          const nextCandidates = candidateSources({
            merged: next,
            installation: read.freshInstallation,
            projectSources: report === null ? [] : projectSourcesOf(report),
          })
          const hosting = yield* Ref.get(hostRef)
          // Setups of the next generation read what is active (the manager marks MCP tools only when mcp loads).
          const previousActive = yield* Ref.getAndUpdate(activeRef, current => ({ ...current, builtin: resolved.ids, members: resolved.members }))
          const previousSettings = yield* Ref.getAndSet(installedSettings, next.plugins.installed)
          const settle = <A, E>(swap: Effect.Effect<A, E>) =>
            swap.pipe(Effect.onError(() => Effect.andThen(Ref.set(activeRef, previousActive), Ref.set(installedSettings, previousSettings))))
          if (Option.isSome(hosting)) {
            yield* settle(
              Effect.flatMap(hosting.value.reconfigure({ base: nextBase, sources: nextCandidates }), outcome =>
                outcome._tag === 'Kept'
                  ? Effect.fail(
                      new PluginApplyFailed({
                        message: `the new plugin set was not loaded: ${outcome.reason}`,
                        hint: 'The previous plugins keep serving; fix the reported plugin or config, then apply again.',
                      }),
                    )
                  : Effect.void,
              ),
            )
          } else {
            yield* settle(shape.reload(nextBase, { strict: true })).pipe(
              Effect.mapError(
                error =>
                  new PluginApplyFailed({
                    message: `the new plugin set was rejected: ${error.errors.map(each => each.message).join('; ')}`,
                    hint: 'The previous plugins keep serving; fix the reported plugin or config, then apply again.',
                  }),
              ),
            )
          }
          const sources = Option.isSome(hosting) ? yield* hosting.value.sources : []
          yield* Ref.update(activeRef, current => ({ ...current, installed: installedIdsOf(sources) }))
          yield* Ref.update(info, current => ({ ...current, plugins: { ...current.plugins, sources, builtin: [...resolved.ids, ...hosted.ids] } }))
          return yield* shape.generation
        })
        yield* Ref.set(applyRef, Option.some(applyLock.withPermit(applyConfig).pipe(Effect.withSpan('plugins apply'))))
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
                      mcpPath: mcpEndpoint(config),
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
