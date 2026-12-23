import * as NodeServices from '@effect/platform-node/NodeServices'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type Plugin } from '@notrecode/kernel/plugin'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import type { SerializedTurn } from '@notrecode/models'
import {
  type BuiltinPlugin,
  forSurface,
  localInvocation,
  Runtime,
  runtimeLayer,
  type RuntimeServices,
  SurfaceConfig,
  type SurfaceOverlay,
} from '@notrecode/runtime'
import { registerPluginApiModules } from '@notrecode/runtime/plugin-api-registry'
import { ConfigProvider, Context, Effect, type FileSystem, Layer, ManagedRuntime, type Path, Record, Schema, Stream, type Types } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { makeClient, type NotrecodeClient } from './client.ts'
import type { Connection } from './connection.ts'

/**
 * A plugin file's imports (`@notrecode/kernel`, `effect`, …) resolve to this process's copies through the `node_modules`
 * shims written beside the plugin files. The module list loads on first use, and stays out of the runtime: a host that
 * never loads a plugin file (a thin terminal client) must not bundle the effect barrel behind it.
 */
registerPluginApiModules(() => import('@notrecode/runtime/plugin-api-modules').then(modules => modules.pluginApiModules))

/** The runtime's optional built-ins `connectLocal` turns on by default, under the same ids (and config keys) as `notre`. */
const localCapabilities = ['models', 'agent-loop', 'instructions', 'memory'] as const
type LocalCapability = (typeof localCapabilities)[number]

type PlatformServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner

export interface LocalOptions {
  /** The installation directory (`NOTRECODE_HOME`). Default: `NOTRECODE_HOME`, else `~/.notrecode`. */
  readonly home?: string
  /** The project whose `.notrecode/` is read (once trusted). Default: the current directory; `null` for none. */
  readonly project?: string | null
  /** Configuration variables (`NOTRECODE_SECRET_<ALIAS>`, …) layered over the process environment. */
  readonly env?: Readonly<Record<string, string>>
  /** `server` also binds the transport from `server.*` in the installation config (the address is in `runtime.info`). */
  readonly profile?: 'local' | 'server'
  /** Overrides `server.host` / `server.port` for this process. */
  readonly server?: { readonly host?: string; readonly port?: number }
  /** Hot plugin loading. Default `off`: a script pays for no watcher; pass `watch` or `once` to load plugin directories. */
  readonly pluginLoad?: 'watch' | 'once' | 'off'
  /** Built-ins turned on unless the config says otherwise. Default: all of `localCapabilities`. */
  readonly capabilities?: ReadonlyArray<LocalCapability>
  /**
   * The `config` built-in as well (`config.*`, `profiles.*`): the settings registry covers every entry this connection
   * boots, so `profiles.list` names the built-ins a profile switches and `notre`-style settings reads work in a full
   * client (the TUI's Settings › Profile equivalent). Default false: a script pays for no settings registry.
   */
  readonly config?: boolean
  /** Scripted model turns: adds the `scripted/*` provider (and makes it the default model) for demos and tests. */
  readonly scripted?: ReadonlyArray<SerializedTurn>
  /** Tests only: adds the `offline/default` demo model, which answers how to add an account. Default false. */
  readonly offlineModel?: boolean
  /** More built-in entries, after the SDK's; one with an id the runtime already declares replaces that entry. */
  readonly builtins?: ReadonlyArray<BuiltinPlugin>
  /**
   * Boot only these of the enabled built-ins, and what they require: a script or a test that calls a few operations pays
   * for no other plugin. The configuration still decides, so an entry it turns off stays off. Needs `pluginLoad: 'off'`,
   * since a plugin file may target any built-in; an id nobody ships fails the first call. Default: every enabled one.
   */
  readonly onlyBuiltins?: ReadonlyArray<string>
  /** Plugins added to every generation (your own operations, fixtures). */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  /** Platform services. Default: `NodeServices.layer`. */
  readonly platform?: Layer.Layer<PlatformServices>
}

/**
 * The runtime's entries as `connectLocal` boots them: the capabilities it turns on by default, the scripted and offline
 * models in the `models` entry's own config, and a scripted turn that names no model starting on `scripted/default`.
 */
const localEntries = (options: LocalOptions, distribution: ReadonlyArray<BuiltinPlugin>): ReadonlyArray<BuiltinPlugin> => {
  const enabled = new Set<LocalCapability>(options.capabilities ?? localCapabilities)
  const models: Types.Mutable<Record<string, Schema.Json>> = {}
  const config: Types.Mutable<NonNullable<SurfaceOverlay['config']>> = {}
  if (options.scripted !== undefined) {
    models['scripted'] = { turns: Schema.decodeUnknownSync(Schema.Json)(options.scripted) }
    config['agent-loop'] = SurfaceConfig.defaults({ modelRoute: { model: 'scripted/default', account: null, effort: null } })
  }
  if (options.offlineModel === true) models['offline'] = true
  if (!Record.isEmptyRecord(models)) config['models'] = SurfaceConfig.forced(models)

  return forSurface([...distribution, pluginManagerBuiltin], { enabled: Object.fromEntries(localCapabilities.map(id => [id, enabled.has(id)])), config })
}

/** `entries`, once every id of `onlyBuiltins` names one: the runtime ignores an unknown id, so a typo would only leave a plugin out. */
const withKnownIds = (entries: ReadonlyArray<BuiltinPlugin>, onlyBuiltins: ReadonlyArray<string> = []): ReadonlyArray<BuiltinPlugin> => {
  const unknown = onlyBuiltins.filter(id => !entries.some(entry => entry.id === id))
  if (unknown.length > 0) throw new Error(`onlyBuiltins: no built-in is called "${unknown.join('", "')}"; \`notre plugins list\` prints the ids`)

  return entries
}

const configLayer = (options: LocalOptions) => {
  const variables = { ...options.env, ...(options.home === undefined ? {} : { NOTRECODE_HOME: options.home }) }
  return Object.keys(variables).length === 0 ? Layer.empty : ConfigProvider.layerAdd(ConfigProvider.fromUnknown(variables), { asPrimary: true })
}

/** The local runtime layer `connectLocal` boots: the chosen profile with the runtime's and the SDK's built-ins. */
const localRuntimeLayer = (options: LocalOptions = {}) => {
  const entriesOf = (distribution: ReadonlyArray<BuiltinPlugin>) =>
    withKnownIds([...localEntries(options, distribution), ...(options.builtins ?? [])], options.onlyBuiltins)
  return runtimeLayer(options.profile ?? 'local', {
    ...(options.project === undefined ? {} : { project: options.project }),
    // `config` last, as in `notre`: its registry covers every entry before it.
    builtins: distribution => (options.config === true ? withConfigBuiltin(entriesOf(distribution)) : entriesOf(distribution)),
    pluginLoad: options.pluginLoad ?? 'off',
    ...(options.onlyBuiltins === undefined ? {} : { onlyBuiltins: options.onlyBuiltins }),
    ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
    ...(options.server === undefined ? {} : { server: options.server }),
  }).pipe(Layer.provideMerge(Layer.mergeAll(options.platform ?? NodeServices.layer, configLayer(options))))
}

/**
 * The in-process channel: a runtime booted on the first call (not before), shared by every later call and closed by
 * `close`. Calls run as the installation's configured participant, scoped to the project, with a fresh correlation id,
 * exactly like `notre` commands. Boot failures (`InvalidConfig`, `SecretNotFound`) reject the first call, with a `hint`.
 */
export const localConnection = (options: LocalOptions = {}): Connection => {
  const managed = ManagedRuntime.make(localRuntimeLayer(options))
  // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- the SDK's entry point: runs only `Effect.cached`, which allocates the lazy boot memo and boots nothing
  const booted = Effect.runSync(
    Effect.cached(
      Effect.gen(function* () {
        const context = yield* managed.contextEffect
        const runtime = Context.get(context, Runtime)
        // Never race boot recovery: it would take this script's first run for a stranded one.
        yield* Effect.ignore(runtime.recovery)
        const info = yield* runtime.info

        return { context, kernel: Context.get(context, Kernel), participant: runtime.config.participant, project: info.project }
      }).pipe(Effect.orDie),
    ),
  )
  const invocationOf = (session: Effect.Success<typeof booted>) => localInvocation({ participant: session.participant, project: session.project })
  const inSession = <A, E>(use: (session: Effect.Success<typeof booted>) => Effect.Effect<A, E, never>) =>
    Effect.flatMap(booted, session => use(session).pipe(withInvocation(invocationOf(session)), Effect.provideContext(session.context)))
  const streamInSession = <A, E>(use: (session: Effect.Success<typeof booted>) => Stream.Stream<A, E, never>) =>
    Stream.unwrap(
      Effect.map(booted, session => use(session).pipe(Stream.provideService(CurrentInvocation, invocationOf(session)), Stream.provideContext(session.context))),
    )
  return {
    channel: 'local',
    participant: Effect.map(booted, session => session.participant),
    invoke: (operation, input) => inSession(session => session.kernel.invoke(operation, input)),
    stream: (operation, input) => streamInSession(session => session.kernel.stream(operation, input)),
    invokeEncoded: (operationId, input) => inSession(session => session.kernel.invokeEncoded(operationId, input)),
    streamEncoded: (operationId, input) => streamInSession(session => session.kernel.streamEncoded(operationId, input)),
    generations: streamInSession(session => session.kernel.generations),
    close: managed.disposeEffect,
  }
}

/** Boots notrecode in this process, lazily, and returns the same client `connect` returns for a remote server. */
export const connectLocal = (options: LocalOptions = {}): NotrecodeClient => makeClient(localConnection(options))
