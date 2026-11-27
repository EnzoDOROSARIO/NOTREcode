import { Caller, type CliCommand, Confirm } from '@maocode/cli-plugin'
import { Effect } from 'effect'
import { type Capability, capabilities } from './capabilities.ts'
import { callerOf, withCaller } from './caller.ts'
import { confirm } from './confirm.ts'
import { cliErrors } from './errors.ts'
import type { RemoteTarget } from './remote-flags.ts'
import { type CliRequirements, withCoreRuntime } from './runtime.ts'

const isCapability = (name: string): name is Capability => capabilities.some(capability => capability === name)

export const runContribution = (options: {
  readonly command: CliCommand
  readonly input: Parameters<CliCommand['run']>[0]
  readonly target: RemoteTarget
  readonly entry: { readonly plugin: string; readonly capabilities?: ReadonlyArray<string> }
}) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<CliRequirements>()
    const run = (caller: typeof Caller.Service) =>
      options.command.run(options.input).pipe(
        Effect.provideService(Caller, caller),
        Effect.provideService(Confirm, question => confirm(question).pipe(Effect.provideContext(context), Effect.mapError(cliErrors.renderError))),
      )
    const wanted = options.entry.capabilities
    if (options.target._tag === 'Local' && wanted?.length === 0) return yield* withCoreRuntime(({ kernel }) => run(callerOf(kernel)))
    if (wanted !== undefined && !wanted.every(isCapability))
      return yield* cliErrors.failure(
        `${options.entry.plugin} declares an unknown CLI capability`,
        'Update the plugin or run `mao plugins info` to inspect its requirements.',
      )
    return yield* withCaller(options.target, wanted === undefined ? {} : { capabilities: wanted }, run)
  })
