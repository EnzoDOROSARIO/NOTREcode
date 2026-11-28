import { Caller, type CliCommand, type CliInput, type CliPlugin, Confirm } from '@maocode/cli-plugin'
import type { Plugin } from '@maocode/kernel'
import type { RuntimeServices } from '@maocode/runtime'
import { ConfigProvider, Effect, Scope } from 'effect'
import { type Capability, capabilities } from './capabilities.ts'
import { callerOf, withCaller } from './caller.ts'
import { confirm } from './confirm.ts'
import { cliErrors } from './errors.ts'
import type { RemoteTarget } from './remote-flags.ts'
import { type CliRequirements, withCoreRuntime } from './runtime.ts'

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
  pluginLoad?: 'watch' | 'once' | 'off'
}

export const runContribution = (options: {
  readonly command: CliCommand
  readonly input: CliInput
  readonly target: RemoteTarget
  readonly entry: { readonly plugin: string; readonly capabilities?: ReadonlyArray<string> }
}) =>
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
      const run = (caller: typeof Caller.Service) =>
        options.command.run({ ...options.input, prepared: prepared?.value }).pipe(
          Effect.mapError(cliErrors.renderError),
          Effect.provideService(Scope.Scope, scope),
          Effect.provideService(Caller, caller),
          Effect.provideService(Confirm, question => confirm(question).pipe(Effect.provideContext(context), Effect.mapError(cliErrors.renderError))),
        )
      const wanted = options.entry.capabilities
      const boot: BootOptions = {}
      if (prepared?.plugins !== undefined) boot.plugins = bootedPlugins(prepared.plugins)
      if (prepared?.pluginLoad !== undefined) boot.pluginLoad = prepared.pluginLoad
      const start = Effect.gen(function* () {
        if (options.target._tag === 'Local' && wanted?.length === 0) return yield* withCoreRuntime(({ kernel }) => run(callerOf(kernel)), boot)
        if (wanted !== undefined && !wanted.every(isCapability))
          return yield* cliErrors.failure(
            `${options.entry.plugin} declares an unknown CLI capability`,
            'Update the plugin or run `mao plugins info` to inspect its requirements.',
          )
        if (wanted !== undefined) boot.capabilities = wanted
        return yield* withCaller(options.target, boot, run)
      })
      // A throwaway installation (`mao get-help --join --temporary-home`) is read by the boot itself, so the override wraps it.
      return yield* prepared?.environment === undefined
        ? start
        : start.pipe(Effect.provide(ConfigProvider.layerAdd(ConfigProvider.fromUnknown(prepared.environment), { asPrimary: true })))
    }),
  )
