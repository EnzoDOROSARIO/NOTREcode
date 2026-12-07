import { Host } from '@maocode/host'
import { serveRestart, type ServeRestarted } from '@maocode/runtime-contracts/serve-restart'
import { Effect, Option, Schedule } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { ServerCalls, thinServerTarget } from '../remote.ts'
import { served } from '../served.ts'
import { CliSettings } from '../settings.ts'

/** How long `mao serve restart` waits for the next server to boot and take the port over. */
const readyWithin = '2 minutes'

/** Where the next server is: serving (the home's record names its pid and answers `/health`), gone, or still booting. */
const nextServer = Effect.fn('serve restart ready')(function* (options: { readonly home: string; readonly pid: number }) {
  const record = yield* served.recorded(options.home)
  if (Option.isSome(record) && record.value.pid === options.pid && Option.isSome(yield* served.liveOrigin(options.home))) return 'serving' as const
  return (yield* (yield* Host).isAlive(options.pid)) ? ('booting' as const) : ('gone' as const)
})

/**
 * `mao serve restart`: asks this home's running `mao serve` for `serve.restart` (one implementation for the CLI, the
 * palette and an agent tool), then waits until the server it started records its own address and answers.
 */
export const restartServe = Effect.gen(function* () {
  const out = yield* Output
  const settings = yield* CliSettings
  const target = yield* thinServerTarget({})
  const home = Option.match(target, { onNone: () => undefined, onSome: found => found.home })
  if (Option.isNone(target) || home === undefined || target.value.addressFrom !== 'recorded')
    return yield* cliErrors.failure(
      'no `mao serve` is running for this home, so there is nothing to restart',
      'Start one with `mao serve`; under a service manager, `mao serve install --now`.',
      'server_unreachable',
    )
  const started: ServeRestarted = yield* ServerCalls.rendered(target.value, serveRestart, {})
  const ready = yield* nextServer({ home, pid: started.nextPid }).pipe(
    Effect.repeat({ schedule: Schedule.spaced('250 millis'), until: state => state !== 'booting' }),
    Effect.timeoutOption(readyWithin),
  )
  // The running server takes its port back from a successor that died, so the person learns it at once, not in 2 minutes.
  if (Option.contains(ready, 'gone'))
    return yield* cliErrors.failure(
      `the next \`mao serve\` (pid ${String(started.nextPid)}) stopped before it served ${started.url}; pid ${String(started.previousPid)} keeps serving`,
      `Read why in ${started.log}, fix what it reports, then run \`mao serve restart\` again.`,
    )
  if (Option.isNone(ready))
    return yield* cliErrors.failure(
      `the next \`mao serve\` (pid ${String(started.nextPid)}) did not serve ${started.url} within ${readyWithin}; pid ${String(started.previousPid)} keeps serving`,
      `Read why in ${started.log}, fix what it reports, then run \`mao serve restart\` again.`,
    )
  if (settings.json) return yield* out.line(JSON.stringify(started))
  yield* out.line(`restarted ${started.url}: pid ${String(started.nextPid)} serves it now`)
  yield* out.line(`pid ${String(started.previousPid)} finishes the turns it drives, then exits; its log is ${started.log}`)
})
