import {
  Caller,
  type CliFailure,
  type CallerShape,
  type CliCommand,
  type CliInput,
  CliKernel,
  type CliKernelShape,
  type CliPlugin,
  Confirm,
  failure,
  Server,
  type ServerShape,
} from '@maocode/cli-plugin'
import type { Plugin } from '@maocode/kernel'
import { Runtime, type RuntimeServices, Secrets } from '@maocode/runtime'
import { ConfigProvider, Effect, Scope, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { type Capability, capabilities } from './capabilities.ts'
import { callerOf, withCaller } from './caller.ts'
import { confirm } from './confirm.ts'
import { cliErrors } from './errors.ts'
import { invokeServer, serverTarget } from './remote.ts'
import type { RemoteTarget } from './remote-flags.ts'
import { type CliRequirements, withCliRuntime, withCoreRuntime } from './runtime.ts'
import type { CliServices } from './shared-runtime.ts'

const isCapability = (name: string): name is Capability => capabilities.some(capability => capability === name)

/**
 * A contribution types the plugins it boots without the runtime's service list (`CliPlugin`, so `@maocode/cli-plugin` never
 * depends on `@maocode/runtime`); the CLI is the side that provides those services, so it is the side that names them.
 */
const bootedPlugins = (plugins: ReadonlyArray<CliPlugin>): ReadonlyArray<Plugin<RuntimeServices>> => {
  // SAFETY: `CliPlugin` is `Plugin<never>`, whose `setup` requires nothing the runtime does not already hold: every service
  // a contributed plugin asks for comes from the profile the CLI boots it in, which is exactly `RuntimeServices`.
  return plugins as ReadonlyArray<Plugin<RuntimeServices>>
}

/** What the profile this command boots takes from it: the capability list stays the manifest row's, not the module's. */
interface BootOptions {
  capabilities?: ReadonlyArray<Capability>
  plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  pluginLoad?: 'watch' | 'once' | 'off' | 'config'
}

/**
 * The installation's running `mao serve`, for a command that declared `remote.url`: the address its own `--url` named, or
 * the one `server.host:server.port` gives, with that server's token resolved here and never sent anywhere else. It is the
 * same resolution and the same wire errors a hand-written command had when it called `invokeServer` itself.
 */
const serverService = Effect.gen(function* () {
  const runtime = yield* Runtime
  const secrets = yield* Secrets
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return {
    invoke: (operation, input, target = {}) =>
      serverTarget(target).pipe(
        Effect.provideService(Runtime, runtime),
        Effect.provideService(Secrets, secrets),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.flatMap(server => invokeServer(server, operation, input)),
      ),
  } satisfies ServerShape
})

/** What a `boot: 'none'` command gets instead of a kernel and a server: it declared it needs neither, so reaching one is its bug. */
const noProfile = () =>
  failure(
    'this command boots no profile',
    'Report it: the command declared `boot: none` in its `prepare` and then reached for the kernel or a server. Drop the declaration, or stop calling.',
    'operation_failed',
  )

/** A `Caller` no booted command reads: reaching it means a command that declared `boot: 'none'` asked for a kernel anyway. */
const bootlessCaller: CallerShape = {
  remote: false,
  invoke: () => Effect.fail(noProfile()),
  invokeTyped: () => Effect.fail(noProfile()),
  invokeEncoded: () => Effect.fail(noProfile()),
  stream: () => Stream.fail(noProfile()),
  streamEncoded: () => Stream.fail(noProfile()),
}

/** The `Server` a bootless command gets: the same answer, because it resolved no address and holds no token. */
const bootlessServer: ServerShape = { invoke: () => Effect.fail(noProfile()) }

export const runContribution = (options: {
  readonly command: CliCommand
  readonly input: CliInput
  readonly target: RemoteTarget
  readonly entry: { readonly plugin: string; readonly capabilities?: ReadonlyArray<string> }
}): Effect.Effect<void, CliFailure, CliRequirements> =>
  // The scope is the command's own: a `prepare` that acquires a directory for a session keeps it until `run` returns.
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Effect.context<CliRequirements>()
      // The command's own scope, provided to it: `prepare` keeps what it acquires here until `run` returns.
      const scope = yield* Effect.scope
      // Everything the command must do while no kernel exists yet: ask for consent, create the object its plugins guard,
      // point the boot at a throwaway home. What it returns is booted with and then handed back to `run`. A contribution
      // reports what went wrong in its own words; rendering it here is the one place that knows the CLI's failure shape,
      // exactly as a hand-written command's handler did.
      const prepared =
        options.command.prepare === undefined
          ? undefined
          : yield* options.command.prepare(options.input).pipe(Effect.mapError(cliErrors.renderError), Effect.provideService(Scope.Scope, scope))
      const run = (services: { readonly caller: typeof Caller.Service; readonly server: ServerShape; readonly kernel: CliKernelShape | undefined }) =>
        options.command.run({ ...options.input, prepared: prepared?.value }).pipe(
          Effect.mapError(cliErrors.renderError),
          Effect.provideService(Scope.Scope, scope),
          Effect.provideService(Caller, services.caller),
          Effect.provideService(Server, services.server),
          Effect.provideService(CliKernel, services.kernel),
          Effect.provideService(Confirm, question => confirm(question).pipe(Effect.provideContext(context), Effect.mapError(cliErrors.renderError))),
        )
      /**
       * A booted command's services: this process's or the server's caller, the installation's running `mao serve`, and —
       * when the profile booted here — the profile itself, which a command that serves a program on its own stdio reads
       * (`CliKernel`). A command told to run elsewhere gets none, and reading it says which flag to drop.
       */
      const booted = (caller: typeof Caller.Service, kernel: CliKernelShape | undefined) =>
        Effect.gen(function* () {
          const server = yield* serverService
          return yield* run({ caller, server, kernel })
        })
      /** This process's profile as a command reads it: its kernel, the project it resolved and the participant it calls as. */
      const kernelHere = (services: CliServices): CliKernelShape => ({
        kernel: services.kernel,
        project: services.project,
        participant: services.runtime.config.participant,
      })
      const wanted = options.entry.capabilities
      const boot: BootOptions = {}
      if (prepared?.plugins !== undefined) boot.plugins = bootedPlugins(prepared.plugins)
      if (prepared?.pluginLoad !== undefined) boot.pluginLoad = prepared.pluginLoad
      const start: Effect.Effect<void, CliFailure, CliRequirements> = Effect.gen(function* () {
        // A command that owns its own process (a worker daemon) boots nothing: no kernel, no storage, no recovery.
        if (prepared?.boot === 'none') return yield* run({ caller: bootlessCaller, server: bootlessServer, kernel: undefined })
        if (wanted !== undefined && !wanted.every(isCapability))
          return yield* cliErrors.failure(
            `${options.entry.plugin} declares an unknown CLI capability`,
            'Update the plugin or run `mao plugins info` to inspect its requirements.',
          )
        if (wanted !== undefined) boot.capabilities = wanted
        // A row that names no capability boots the core profile, so it never imports a model provider, the tools or the
        // agent loop — unless it loads the installation's plugin files, which may extend any capability.
        if (options.target._tag === 'Local' && wanted?.length === 0 && boot.pluginLoad !== 'config')
          return yield* withCoreRuntime(services => booted(callerOf(services.kernel), kernelHere(services)), {
            ...(boot.plugins === undefined ? {} : { plugins: boot.plugins }),
            ...(boot.pluginLoad === undefined ? {} : { pluginLoad: boot.pluginLoad }),
          })
        // A local boot is this process's own profile, so the command reaches its kernel; a remote one sends its calls to
        // the installation's `mao serve` and has no kernel of its own to hand out.
        if (options.target._tag === 'Local') return yield* withCliRuntime(services => booted(callerOf(services.kernel), kernelHere(services)), boot)
        return yield* withCaller(options.target, boot, caller => booted(caller, undefined))
      })
      // A throwaway installation (`mao get-help --join --temporary-home`) is read by the boot itself, so the override wraps it.
      return yield* prepared?.environment === undefined
        ? start
        : start.pipe(Effect.provide(ConfigProvider.layerAdd(ConfigProvider.fromUnknown(prepared.environment), { asPrimary: true })))
    }),
  )
