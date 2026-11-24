import { Kernel, type KernelShape, type Plugin } from '@maocode/kernel'
import { type DecisionRing, type UsageStore } from '@maocode/observability'
import { Runtime, RuntimeConfig, Secrets, builtinPlugins, local, withLocalParticipant, type RuntimeServices, type RuntimeShape } from '@maocode/runtime'
import { Effect, type Stdio, type Layer, type Terminal } from 'effect'
import type { SqlClient } from 'effect/sql'
import { cliErrors } from './errors.ts'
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

export interface CoreRuntimeOptions {
  readonly pluginLoad?: 'watch' | 'once' | 'off'
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
}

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
    return yield* program.pipe(
      Effect.provide(layer),
      Effect.catch(error => Effect.fail(cliErrors.renderError(error))),
    )
  })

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
    const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
    const layer: ProfileLayer = local({
      project,
      builtins: builtinPlugins,
      pluginLoad: options.pluginLoad ?? 'off',
      ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
    })
    return yield* boot(layer, project, use)
  })

export interface CliRuntimeOptions {
  /** Capabilities to turn on by default; omitted means every one of them. */
  readonly capabilities?: ReadonlyArray<Capability>
  readonly pluginLoad?: 'watch' | 'once' | 'off'
  readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  readonly mode?: 'local' | 'server'
  /** New threads get their JJ workspace in `threads.create` (`mao chat new --workspace`). */
  readonly autoWorkspace?: boolean
  /** `server.host` / `server.port` override for the transport the server profile binds (`mao serve --port`). */
  readonly server?: { readonly host?: string; readonly port?: number }
}

const everyCapability: ReadonlyArray<Capability> = ['models', 'tools', 'instructions', 'memory', 'workspace', 'agent-loop']

/**
 * The full profile: the runtime, the CLI's capability built-ins, and the scripted provider when `MAOCODE_SCRIPTED_MODEL`
 * is set. Every command module calls this dynamically, so a command that lists no capability never evaluates one.
 */
export const withCliRuntime = <A, E>(
  use: (services: CliServices) => Effect.Effect<A, E, CliEnvironment>,
  options: CliRuntimeOptions = {},
): Effect.Effect<A, import('./errors.ts').CliFailure | E, CliRequirements> =>
  Effect.gen(function* () {
    const project = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
    // Imported here, not at the module top: a core-only command never evaluates the capability plugins.
    const { cliRuntimeLayer } = yield* Effect.promise(() => import('./profile.ts'))
    const enabled = new Set<Capability>(options.capabilities ?? everyCapability)
    // Only a command that can call a model loads the script; the file itself is read from MAOCODE_SCRIPTED_MODEL.
    const scriptedTurns = enabled.has('models') ? yield* loadScriptedTurns : undefined
    const layer: ProfileLayer = yield* cliRuntimeLayer({
      project,
      scriptedTurns,
      ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
      ...(options.pluginLoad === undefined ? {} : { pluginLoad: options.pluginLoad }),
      ...(options.plugins === undefined ? {} : { plugins: options.plugins }),
      ...(options.mode === undefined ? {} : { mode: options.mode }),
      autoWorkspace: options.autoWorkspace ?? false,
      ...(options.server === undefined ? {} : { server: options.server }),
    })
    return yield* boot(layer, project, use)
  })
