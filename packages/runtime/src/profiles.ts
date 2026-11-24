import { Kernel, layer as kernelLayer, type Plugin } from '@maocode/kernel'
import { decisionRing, sqlUsageStore } from '@maocode/observability'
import { recoverRuns, type RecoveryReport, runsRecover } from '@maocode/runs'
import type { PluginHostOptions } from '@maocode/plugin-host'
import type { RunningServer } from '@maocode/transport'
import { Clock, Context, Effect, Fiber, FileSystem, Layer, Option, Ref } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { SqlClient } from 'effect/sql'
import { type BuiltinPlugin, builtinPlugins, resolveBuiltins, type RuntimeServices } from './builtins.ts'
import { loadConfig, type MaocodeConfig, type PluginLoad, RuntimeConfig } from './config.ts'
import { withLocalParticipant } from './participant.ts'
import { type Profile, type RuntimeInfo, runtimePlugin } from './runtime-plugin.ts'
import { layerEnvSecrets } from './secrets.ts'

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
      yield* fs.makeDirectory(config.dataDir, { recursive: true })
      const info = yield* Ref.make<RuntimeInfo>({
        profile,
        home: config.home,
        project: config.project,
        participant: config.participant,
        sqlite: config.sqlite,
        plugins: { load, sources: load === 'off' ? [] : config.plugins.sources, builtin: builtins.ids },
        approvals: config.approvals.mode,
        bootMillis: null,
        server: null,
      })
      const base = [runtimePlugin(info), ...builtins.plugins, ...(options.plugins ?? [])]

      // Storage is provided to the kernel layer, so one connection lives exactly as long as the runtime.
      const storage = (options.sqlite ?? nodeSqlite)(config.sqlite)
      const services = Layer.mergeAll(Layer.succeed(RuntimeConfig, config), layerEnvSecrets({ mapping: config.secrets }), decisionRing(), sqlUsageStore).pipe(
        Layer.provideMerge(storage),
      )
      const kernel = kernelLayer(base).pipe(Layer.provideMerge(services))

      const boot = Effect.gen(function* () {
        const shape = yield* Kernel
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
                  module => module.startServer({ config, kernel: shape }),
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
