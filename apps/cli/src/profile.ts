import type { Plugin } from '@notrecode/kernel/plugin'
import { type CapabilityBuiltinsOptions, capabilityBuiltins, offlineModelFlag, type PlatformServices } from '@notrecode/capability-builtins/builtins'
import { capabilities, type Capability } from './capabilities.ts'
import { ProfileStorageDrivers } from './profile-storage-drivers.ts'
import type { StorageDriver } from '@notrecode/storage'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { builtinPlugins, local, server, type BuiltinPlugin, type RuntimeServices, type ServerHandoff } from '@notrecode/runtime'
import { Context, Effect, FileSystem, Layer, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import type { ServeRestarted, ServeRestartFailed } from '@notrecode/runtime-contracts/serve-restart'

/**
 * One turn of a `NOTRECODE_SCRIPTED_MODEL` script: the shape `capabilityBuiltins` hands the models entry, read off that
 * entry's own signature so this file names no plugin (`@notrecode/models` owns it, and the CLI must not import it).
 */
type ScriptedStep = NonNullable<CapabilityBuiltinsOptions['scriptedTurns']>[number]

/** Optional capabilities: the ids live in `./capabilities.ts`, so a command that reads them never loads this profile. */
export { capabilities, type Capability } from './capabilities.ts'
export type { PlatformServices }

/**
 * The one declaration of the capability built-ins, shared with the dev web app: it keeps them in the list even when a
 * command does not turn them on, and each entry imports its plugin only when enabled.
 */
export interface CliBuiltinsOptions {
  readonly project: string
  readonly enabled: ReadonlySet<Capability>
  readonly platform: Layer.Layer<PlatformServices>
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** The model a scripted turn that names none starts on, from the script's `model`; `scripted/default` when omitted. */
  readonly scriptedModel?: string | undefined
  /** Turn on auto-workspace provisioning for the threads this profile creates. */
  readonly autoWorkspace: boolean
  /** Load the test-only offline demo model (`NOTRECODE_OFFLINE_MODEL=1`). */
  readonly offlineModel?: boolean
  /** Keep only these built-in entry ids (`ProfileBuiltins`); omitted means every entry. The `config` entry is always added. */
  readonly builtins?: ReadonlyArray<string>
}

/**
 * The runtime's built-ins plus one entry per capability. Entries stay in the list even when the command does not turn
 * them on, so a config that enables one is honoured (and unknown built-in ids still fail); `enabledByDefault` is what
 * keeps `notre ops` from loading model providers, the tools and the agent loop.
 */
export const cliBuiltins = (options: CliBuiltinsOptions): ReadonlyArray<BuiltinPlugin> => {
  const entries = [
    ...builtinPlugins,
    pluginManagerBuiltin,
    ...capabilityBuiltins({
      project: options.project,
      platform: options.platform,
      enabled: options.enabled,
      scriptedTurns: options.scriptedTurns,
      scriptedModel: options.scriptedModel,
      offlineModel: options.offlineModel === true,
      autoWorkspace: options.autoWorkspace,
      // The turn's context variables (`NOTRE_THREAD_ID`, `NOTRE_CLI`, …) so a nested `notre` call targets the same run.
      turnContext: true,
    }),
  ]
  // `config` comes last: its settings registry covers every entry before it, so a pinned set narrows the registry too.
  const only = options.builtins
  return withConfigBuiltin(only === undefined ? entries : entries.filter(entry => only.includes(entry.id)), { enabledByDefault: options.enabled.has('config') })
}

export interface CliRuntimeOptions {
  readonly project: string
  /** Capabilities the command turns on by default. Omitted: all of them. */
  readonly capabilities?: ReadonlyArray<Capability>
  /** Keep only these built-in entry ids; omitted means every entry (`ProfileBuiltins` feeds it). */
  readonly builtins?: ReadonlyArray<string>
  /** Boot only these of the enabled entries and what they require; the list keeps every entry for config and settings. */
  readonly onlyBuiltins?: ReadonlyArray<string>
  readonly recoverRuns?: boolean
  /** Extra plugins the runtime loads for every command (the ops registry, tests). */
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  /** Hot plugin loading. One-shot commands pass `off` so the plugin host is never imported; `config` keeps `plugins.load`. */
  readonly pluginLoad?: 'watch' | 'once' | 'off' | 'config'
  /** Scripted model turns (`NOTRECODE_SCRIPTED_MODEL`); turns on the scripted provider. */
  readonly scriptedTurns: ReadonlyArray<ScriptedStep> | undefined
  /** The model those turns start on when they name none: the file's `model`, else `scripted/default`. */
  readonly scriptedModel?: string | undefined
  /** `chat new --workspace`: new threads get their JJ workspace in `threads.create`. */
  readonly autoWorkspace?: boolean
  readonly mode?: 'local' | 'server'
  /** `notre serve --hot`: a built-in plugin's source saved in this checkout reloads in this process. */
  readonly hot?: boolean
  /** `server.host` / `server.port` override for the transport the server profile binds, and a takeover's handoff. */
  readonly server?: {
    readonly host?: string
    readonly port?: number | undefined
    readonly handoff?: ServerHandoff | undefined
    /** `serve.restart` in this process: the `notre serve` command starts its successor (`apps/cli/src/serve-handoff.ts`). */
    readonly restart?: Effect.Effect<ServeRestarted, ServeRestartFailed> | undefined
  }
  /** Storage drivers this boot adds beside `sqlite` (`ProfileStorageDrivers`): a counting driver in a budget test. */
  readonly storageDrivers?: ReadonlyArray<StorageDriver>
}

/**
 * The composition root of every command: the local (or server) runtime profile with the CLI's built-in list.
 * It is an effect because the tools and workspace plugins need the platform services the caller provides.
 */
export const cliRuntimeLayer = (options: CliRuntimeOptions) =>
  Effect.gen(function* () {
    // Only these three: `Effect.context` answers the caller's whole context, `Scope` included, so a built-in that provides
    // `platform` to its setup forked into the caller's scope (the shared server's first terminal connection) instead of its
    // generation's, and the turns of every later terminal started no run.
    const platform = Context.pick(FileSystem.FileSystem, Path.Path, ChildProcessSpawner.ChildProcessSpawner)(yield* Effect.context<PlatformServices>())
    const onlyStorage = yield* ProfileStorageDrivers
    const storageDrivers: Pick<CliRuntimeOptions, 'storageDrivers'> = onlyStorage.length === 0 ? {} : { storageDrivers: onlyStorage }
    const enabled = new Set<Capability>(options.capabilities ?? capabilities)
    const pinned: Pick<CliBuiltinsOptions, 'builtins'> = options.builtins === undefined ? {} : { builtins: options.builtins }
    const narrowed: Pick<CliRuntimeOptions, 'onlyBuiltins'> = options.onlyBuiltins === undefined ? {} : { onlyBuiltins: options.onlyBuiltins }
    const builtins = cliBuiltins({
      project: options.project,
      enabled,
      platform: Layer.succeedContext(platform),
      scriptedTurns: options.scriptedTurns,
      scriptedModel: options.scriptedModel,
      offlineModel: yield* offlineModelFlag,
      autoWorkspace: options.autoWorkspace ?? false,
      ...pinned,
    })

    const profileOptions = {
      project: options.project,
      builtins,
      ...narrowed,
      recoverRuns: options.recoverRuns ?? true,
      ...(options.pluginLoad === 'config' ? {} : { pluginLoad: options.pluginLoad ?? 'off' }),
      ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
      ...(options.server === undefined ? {} : { server: options.server }),
      hot: options.hot === true,
      ...storageDrivers,
    }
    return options.mode === 'server' ? server(profileOptions) : local(profileOptions)
  })

/**
 * The services every profile layer provides: the kernel, the runtime and what a command handler may use. Read off
 * `cliRuntimeLayer`'s own answer so the CLI names no plugin for the services a plugin also provides (`UsageStore` and
 * `DecisionRing` are `@notrecode/observability`'s).
 */
export type ProfileLayer = Effect.Success<ReturnType<typeof cliRuntimeLayer>>
