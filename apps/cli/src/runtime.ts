import { Kernel, type KernelShape, Notices, type Plugin } from '@maocode/kernel'
import { pluginManagerBuiltin } from '@maocode/plugin-manager/builtin'
import type { DecisionRing, UsageStore } from '@maocode/observability'
import {
  Runtime,
  RuntimeConfig,
  Secrets,
  builtinPlugins,
  type BuiltinPlugin,
  loadConfig,
  loadInstallation,
  local,
  makeProjectTrust,
  runtimePaths,
  withLocalParticipant,
  type RuntimeServices,
  type RuntimeShape,
} from '@maocode/runtime'
import { Cause, Config, Context, Effect, Exit, FileSystem, Option, Ref, Stdio, type Layer, type Terminal } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import type { SqlClient } from 'effect/sql'
import { cliErrors } from './errors.ts'
import { commandBuiltins, invokedCommand } from './exposed/command-boot.ts'
import { watchedKernel } from './exposed/watched-kernel.ts'
import { noticeSink } from './notices.ts'
import { Output } from './output.ts'
import type { Capability, PlatformServices } from './profile.ts'
import { projectPath } from './project.ts'
import { loadScriptedTurns } from './scripted.ts'

/**
 * What a command handler may use. The kernel, the runtime shape and secrets come from the profile layer; the platform
 * services, the terminal and the output sinks are provided once by the entry point.
 */
export type CliEnvironment = PlatformServices | Stdio.Stdio | Terminal.Terminal | Output | Kernel | Runtime | Secrets

/** What the caller must provide: everything a command may use that the profile does not build itself. */
export type CliRequirements = PlatformServices | Stdio.Stdio | Terminal.Terminal | Output

/** What every profile layer provides (the runtime's output plus the kernel and the boot services). */
type ProfileLayer = Layer.Layer<
  Kernel | Runtime | RuntimeConfig | Secrets | SqlClient.SqlClient | UsageStore | DecisionRing,
  unknown,
  PlatformServices | Stdio.Stdio | Terminal.Terminal
>

export interface CliServices {
  readonly kernel: KernelShape
  readonly runtime: RuntimeShape
  readonly project: string
}

/**
 * A runtime that is already up (the REPL's). Commands run inside it reuse its kernel instead of booting a second one:
 * a second boot would run `runs.recover` and could resume the REPL's own in-flight run as if it were stranded.
 */
export interface SharedRuntimeShape {
  readonly services: CliServices
  readonly context: Context.Context<Kernel | Runtime | Secrets>
}

export const SharedRuntime = Context.Reference<SharedRuntimeShape | undefined>('maocode/cli/SharedRuntime', { defaultValue: () => undefined })

/**
 * The built-in entry ids a profile composes: unset (every real boot) means every entry the CLI ships. The render-parity
 * baselines provide a fixed, minimal set, so a baseline proves what a command prints and not the built-in list of the
 * day: adding a built-in or one of its settings moves no baseline, while a deliberate printer change still fails one.
 */
export const ProfileBuiltins = Context.Reference<ReadonlyArray<string> | undefined>('maocode/cli/ProfileBuiltins', {
  defaultValue: () => undefined,
})

/** Runs `use` on the shared runtime when there is one; `undefined` means the caller boots its own profile. */
const onSharedRuntime = <A, E>(use: (services: CliServices) => Effect.Effect<A, E, CliEnvironment>) =>
  Effect.gen(function* () {
    const shared = yield* SharedRuntime
    if (shared === undefined) return undefined
    return { value: yield* use(shared.services).pipe(Effect.provideContext(shared.context), Effect.mapError(cliErrors.renderError)) }
  })

export interface CoreRuntimeOptions {
  readonly pluginLoad?: 'watch' | 'once' | 'off'
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
}

/**
 * A one-shot command loads plugin files once (never watches), so an installation or project plugin that replaces or
 * decorates an operation serves the CLI exactly as it serves the server. When no source directory holds a
 * `*.plugin.ts` file, or `plugins.load` is `off`, the plugin host is not imported at all, which keeps the fast path fast.
 * Trust is asked first, like the runtime does at boot: an untrusted project's `.maocode/config.json` is never read (a
 * broken one cannot fail the command) and its plugin directories never count.
 */
/**
 * `once` when a plugin source holds a plugin file, or when `withPluginHost` (full-profile commands, which start, wake and
 * drive runs): a run pins every plugin of the generation that started it, the plugin host's own included, so a command
 * booted without it could not wake a run `mao serve` (which always loads it) started, nor the reverse (`PlanDrift`).
 */
const oneShotPluginLoad = (project: string, options: { readonly withPluginHost: boolean }) =>
  Effect.gen(function* () {
    // `mao --safe` / `MAOCODE_SAFE=1`: no plugin files at all, so a broken one cannot stop the recovery command.
    if (Option.getOrElse(yield* Config.option(Config.String('MAOCODE_SAFE')), () => '') !== '') return 'off' as const
    const fs = yield* FileSystem.FileSystem
    const paths = yield* runtimePaths({ project })
    const installation = yield* loadInstallation({ home: paths.home })
    const trust = yield* makeProjectTrust({
      home: paths.home,
      policy: { default: installation.value.trust?.default ?? 'ask', reaskOnChange: installation.value.trust?.reaskOnChange ?? true },
    }).pipe(Effect.provide(Digest.layerWebCrypto))
    const report = paths.project === null ? null : yield* trust.status(paths.project)
    const config = yield* loadConfig({ project, installation, includeProject: report === null || report.status === 'trusted' })
    if (config.plugins.load === 'off') return 'off' as const
    const holdsPlugins = yield* Effect.forEach(
      config.plugins.sources,
      source =>
        fs.readDirectory(source.directory).pipe(
          Effect.map(names => names.some(name => name.endsWith('.plugin.ts') && !name.startsWith('.'))),
          // A missing directory holds no plugin; the runtime reports real configuration problems at boot.
          Effect.orElseSucceed(() => false),
        ),
      { concurrency: 'unbounded' },
    )
    return options.withPluginHost || holdsPlugins.some(Boolean) ? ('once' as const) : ('off' as const)
  }).pipe(Effect.mapError(cliErrors.renderError))

/** Runs `use` inside `layer`, under the configured participant, and renders an expected failure as `CliFailure`. */
const boot = <A, E>(
  layer: ProfileLayer,
  project: string,
  use: (services: CliServices) => Effect.Effect<A, E, CliEnvironment>,
): Effect.Effect<A, import('./errors.ts').CliFailure | E, CliRequirements> =>
  Effect.gen(function* () {
    const program = Effect.gen(function* () {
      const kernel = yield* Kernel
      const runtime = yield* Runtime
      // Never race boot recovery: it would see this command's new runs as stranded and resume one mid-flight.
      yield* Effect.ignore(runtime.recovery)
      // Provenance (thread author, message author, approval mode) is the installation's configured participant.
      return yield* use({ kernel, runtime, project }).pipe(
        withLocalParticipant({ participant: runtime.config.participant, project, correlationId: crypto.randomUUID() }),
      )
    })
    // The notice channel this process prints through (`notices.ts`). Provided before the layer, so every plugin setup
    // of the generation raises into the CLI's own voice instead of writing a log record on a person's terminal.
    const notices = yield* noticeSink
    return yield* program.pipe(
      Effect.provide(layer),
      Effect.provideService(Notices, notices),
      Effect.catch(error => Effect.fail(cliErrors.renderError(error))),
    )
  })

/**
 * The built-in entries a hand-written command boots: the operations its command-table row names, each with the boot set
 * the shipped snapshot records for it. `None` boots every enabled entry, and it is the answer whenever the derivation is
 * unsure (`./exposed/command-boot.ts`). Read from this process's argv, so a REPL or a bare `mao` narrows nothing.
 */
const commandOnlyBuiltins: Effect.Effect<Option.Option<ReadonlyArray<string>>, never, Stdio.Stdio> = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  return yield* commandBuiltins({ command: invokedCommand(args), bundled: globalThis.MAO_BUILD_ID !== undefined })
})

/**
 * Runs `use` on the narrowed layer. When the call reaches an entry that boot left out, or the narrowed generation does
 * not boot at all, the same command runs once more on the full layer: only a query narrows, so the rerun repeats no
 * effect. A failure the call met on its own (a missing thread, a refused guard) stays a failure.
 */
const bootNarrowed = <A, E>(options: {
  readonly only: ReadonlyArray<string>
  readonly narrowed: Effect.Effect<ProfileLayer, never, CliRequirements>
  readonly full: Effect.Effect<ProfileLayer, never, CliRequirements>
  readonly project: string
  readonly use: (services: CliServices) => Effect.Effect<A, E, CliEnvironment>
}): Effect.Effect<A, import('./errors.ts').CliFailure | E, CliRequirements> =>
  Effect.gen(function* () {
    const entered = yield* Ref.make(false)
    const missed = yield* Ref.make(false)
    const narrowed = yield* Effect.exit(
      Effect.flatMap(options.narrowed, layer =>
        boot(layer, options.project, services =>
          Effect.andThen(Ref.set(entered, true), options.use({ ...services, kernel: watchedKernel(services.kernel, missed) })),
        ),
      ),
    )
    if (Exit.isSuccess(narrowed)) return narrowed.value
    const rerun = !Cause.hasInterruptsOnly(narrowed.cause) && ((yield* Ref.get(missed)) || !(yield* Ref.get(entered)))
    if (!rerun) return yield* Effect.failCause(narrowed.cause)
    yield* Effect.logDebug('the narrowed boot did not serve this command; running it on every built-in', narrowed.cause)
    return yield* Effect.flatMap(options.full, layer => boot(layer, options.project, options.use))
  }).pipe(Effect.withSpan('cli command narrowed', { attributes: { builtins: options.only.length } }))

/**
 * The core profile: the runtime's built-in plugins only (threads, runs, usage, decisions, runtime.info) plus what the
 * command adds. Commands that need no capability use it, so they never import a model provider, the tools or the agent
 * loop. Chosen as a layer type rather than inferred: `local` returns a structural layer whose exact output is long.
 */
export const withCoreRuntime = <A, E>(
  use: (services: CliServices) => Effect.Effect<A, E, CliEnvironment>,
  options: CoreRuntimeOptions = {},
): Effect.Effect<A, import('./errors.ts').CliFailure | E, CliRequirements> =>
  Effect.gen(function* () {
    const shared = yield* onSharedRuntime(use)
    if (shared !== undefined) return shared.value
    const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
    const only = yield* ProfileBuiltins
    const pluginLoad = options.pluginLoad ?? 'off'
    const coreOptions = {
      project,
      builtins: [...builtinPlugins, pluginManagerBuiltin, ...capabilityPlaceholders].filter(entry => only === undefined || only.includes(entry.id)),
      pluginLoad,
      ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
    }
    // A narrowed boot recovers no run: recovery is a write, and a narrowed boot is a query's.
    const layerOf = (narrowed: ReadonlyArray<string> | undefined): Effect.Effect<ProfileLayer> =>
      Effect.succeed(narrowed === undefined ? local(coreOptions) : local({ ...coreOptions, onlyBuiltins: narrowed, recoverRuns: false }))
    // Only a one-shot boot that loads no plugin file may narrow: a plugin file can extend any operation.
    const derived = pluginLoad === 'off' ? yield* commandOnlyBuiltins : Option.none()
    if (Option.isNone(derived)) return yield* boot(yield* layerOf(undefined), project, use)
    return yield* bootNarrowed({ only: derived.value, narrowed: layerOf(derived.value), full: layerOf(undefined), project, use })
  })

export interface CliRuntimeOptions {
  /** Capabilities to turn on by default; omitted means every one of them. */
  readonly capabilities?: ReadonlyArray<Capability>
  /** Keep only these built-in entry ids; omitted means every entry (`ProfileBuiltins` feeds it). */
  readonly builtins?: ReadonlyArray<string>
  /**
   * Boot only these of the enabled entries and what they require (a one-shot query, `exposed/narrow.ts`). Ignored when
   * plugin files load: a plugin file may extend any operation, so that command boots everything.
   */
  readonly onlyBuiltins?: ReadonlyArray<string>
  /** A generated query that limits capabilities must not recover a run pinned to a full generation. */
  readonly readOnly?: boolean
  /**
   * Boot recovery of stranded runs (`runs.recover`). `false` for a command that only watches a turn: a reader must never
   * take a turn over from the driver that holds it, nor resume one whose driver is gone behind the user's back.
   */
  readonly recoverRuns?: boolean | undefined
  /** `config`: the installation's `plugins.load` (default `watch`), for long-running commands. Omitted: one-shot loading. */
  readonly pluginLoad?: 'watch' | 'once' | 'off' | 'config'
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  readonly mode?: 'local' | 'server'
  /** New threads get their JJ workspace in `threads.create` (`mao chat new --workspace`). */
  readonly autoWorkspace?: boolean
  /** `server.host` / `server.port` override for the transport the server profile binds (`mao serve --port`). */
  readonly server?: { readonly host?: string; readonly port?: number }
}

const everyCapability: ReadonlyArray<Capability> = [
  'models',
  'tools',
  'instructions',
  'memory',
  'workspace',
  'checkpoints',
  'processes',
  'code-intel',
  'agent-loop',
  'config',
  'watchtower',
]

/**
 * The capability entries under their ids, loading nothing: a core command never needs them, but a config file that
 * configures one (`mao config set models.attemptsPerModel 2`) must not make it fail as an unknown built-in.
 */
const capabilityPlaceholders: ReadonlyArray<BuiltinPlugin> = [...everyCapability, 'sessions', 'ai-accounts', 'agent-runtimes'].map(id => ({
  id,
  description: `${id} (loaded by the full CLI profile)`,
  enabledByDefault: false,
  resolve: () => Effect.succeed([]),
}))

/**
 * The full profile: the runtime, the CLI's capability built-ins, and the scripted provider when `MAOCODE_SCRIPTED_MODEL`
 * is set. Every command module calls this dynamically, so a command that lists no capability never evaluates one.
 */
export const withCliRuntime = <A, E>(
  use: (services: CliServices) => Effect.Effect<A, E, CliEnvironment>,
  options: CliRuntimeOptions = {},
): Effect.Effect<A, import('./errors.ts').CliFailure | E, CliRequirements> =>
  Effect.gen(function* () {
    const shared = yield* onSharedRuntime(use)
    if (shared !== undefined) return shared.value
    const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
    // Imported here, not at the module top: a core-only command never evaluates the capability plugins.
    const { cliRuntimeLayer } = yield* Effect.promise(() => import('./profile.ts'))
    const pluginLoad = options.pluginLoad ?? (yield* oneShotPluginLoad(project, { withPluginHost: options.capabilities === undefined }))
    // Plugin files may extend any capability's operations (agent.run, models.invoke, ...): a command that loads them boots
    // every capability, so a plugin is never rejected because this command did not need its target.
    // The command's own list still applies on top: `sessions` and `ai-accounts` are opt-in even then.
    const capabilityList =
      pluginLoad === 'off' ? options.capabilities : options.capabilities === undefined ? undefined : [...everyCapability, ...options.capabilities]
    const enabled = new Set<Capability>(capabilityList ?? everyCapability)
    // Only a command that can call a model loads the script; the file itself is read from MAOCODE_SCRIPTED_MODEL.
    const scripted = enabled.has('models') ? yield* loadScriptedTurns : undefined
    const only = yield* ProfileBuiltins
    const pinned: Pick<CliRuntimeOptions, 'builtins'> = only === undefined ? {} : { builtins: only }
    // A read that limits capabilities must not recover a run pinned to a full generation: recovery is a write.
    const scopedRead = options.readOnly === true && options.capabilities !== undefined
    const baseOptions = {
      project,
      recoverRuns: options.recoverRuns ?? !scopedRead,
      scriptedTurns: scripted?.turns,
      scriptedModel: scripted?.model,
      ...pinned,
      ...(capabilityList === undefined ? {} : { capabilities: capabilityList }),
      pluginLoad,
      ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
      ...(options.mode === undefined ? {} : { mode: options.mode }),
      autoWorkspace: options.autoWorkspace ?? false,
      ...(options.server === undefined ? {} : { server: options.server }),
    }
    const layerOf = (narrowed: ReadonlyArray<string> | undefined): Effect.Effect<ProfileLayer, never, CliRequirements> =>
      cliRuntimeLayer(
        narrowed !== undefined
          ? { ...baseOptions, onlyBuiltins: narrowed, recoverRuns: false }
          : options.onlyBuiltins === undefined
            ? baseOptions
            : { ...baseOptions, onlyBuiltins: options.onlyBuiltins, recoverRuns: false },
      )
    // A generated query passes its own boot set; a hand-written one derives it from its command-table row.
    const derived = pluginLoad === 'off' && options.onlyBuiltins === undefined ? yield* commandOnlyBuiltins : Option.none()
    if (Option.isNone(derived)) return yield* boot(yield* layerOf(undefined), project, use)
    return yield* bootNarrowed({ only: derived.value, narrowed: layerOf(derived.value), full: layerOf(undefined), project, use })
  })
