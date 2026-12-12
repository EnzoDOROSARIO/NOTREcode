import { Caller, type CliFailure, defineCliCommand, isoTime, Output, render } from '@notrecode/cli-plugin'
import { presentation } from '@notrecode/cli-plugin/presentation'
import { Effect, Schema } from 'effect'
import { capabilitiesList } from '../contracts.ts'
import { federationOff, homeOf } from './federation-off.ts'

/**
 * The two answers that mean "the federation plugin is not loaded here": an in-process kernel has no operation by that id
 * (`ResolutionError` kind `UnknownOperation`), and a server refuses an id it does not serve as unexposed (it reports an
 * unknown operation exactly like an unexposed one, so a caller cannot probe the registry). Any other failure is real.
 */
const federationUnavailable = (error: CliFailure) =>
  (error.code === 'not_found' && error.message.startsWith('capabilities.list: UnknownOperation')) ||
  (error.message.startsWith('capabilities.list was refused by transport') && error.message.includes('is not exposed by this server'))

/** Capabilities other installations granted a participant whose key lives here, with the current host. */
const remoteList = () =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const held = yield* Effect.result(caller.invoke(capabilitiesList, {}))
    if (held._tag === 'Failure') {
      if (!federationUnavailable(held.failure)) return yield* Effect.fail(held.failure)
      return yield* Effect.fail(federationOff(yield* homeOf(caller)))
    }
    yield* render(
      held.success,
      held.success.length === 0
        ? Effect.forEach(
            presentation.emptyState({
              subject: 'no remote threads',
              scope: 'shared with this installation',
              next: { command: '`notre accept <invitation>`', why: 'an invitation from the installation that owns the thread' },
            }),
            line => out.line(line),
            { discard: true },
          )
        : Effect.forEach(
            held.success,
            capability => out.line(`${capability.resource}\t${capability.host}\t${capability.operations.join(',')}\t${isoTime(capability.expiresAt)}`),
            { discard: true },
          ),
    )
  })

/** Threads another installation shared with a participant whose key lives here: the capabilities this installation holds. */
export const listRemoteThreads = defineCliCommand({ args: Schema.Struct({}), flags: Schema.Struct({}), run: remoteList })
