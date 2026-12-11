import { Host } from '@maocode/host'
import { serveRestart, type ServeRestarted } from '@maocode/runtime-contracts/serve-restart'
import { Duration, Effect, Option, Schedule } from 'effect'
import { browserOpen } from '../browser-open.ts'
import { diskConfig } from '../disk-config.ts'
import { cliErrors } from '../errors.ts'
import { loginLinkFor, loginLinkLine } from '../login-link.ts'
import { Output } from '../output.ts'
import { projectPath } from '../project.ts'
import { ServerCalls, thinServerTarget } from '../remote.ts'
import { served, type LiveServer } from '../served.ts'
import { startSuccessor } from '../serve-successor.ts'
import { ServerHttp } from '../server-call.ts'
import { CliSettings } from '../settings.ts'

/**
 * How long `mao serve restart` waits for the next server to serve: `server.restartReadyMs`, 2 minutes by default. A host
 * that booted the successor on a loaded machine can take longer, and the wait is a setting rather than a fixed number.
 */
const readyWithin = Effect.gen(function* () {
  const disk = yield* diskConfig({ project: yield* projectPath })
  return Duration.millis(disk.config.server.restartReadyMs)
}).pipe(Effect.catchCause(() => Effect.succeed(Duration.minutes(2))))

/** Where the next server is: serving (the home's record names its pid and answers `/health`), gone, or still booting. */
const nextServer = Effect.fn('serve restart ready')(function* (options: { readonly home: string; readonly pid: number }) {
  const live = yield* served.liveServer(options.home)
  if (Option.isSome(live) && live.value.pid === options.pid) return live.value
  return (yield* (yield* Host).isAlive(options.pid)) ? ('booting' as const) : ('gone' as const)
})

const serverVersion = Effect.fn('serve restart version')(function* (server: LiveServer) {
  if (server.version !== undefined) return server.version
  const found = yield* served.versionOf(
    Effect.gen(function* () {
      const target = yield* thinServerTarget({ url: server.url })
      if (Option.isNone(target)) return undefined
      return yield* ServerHttp.post(target.value, 'installation.version', {})
    }),
  )
  return Option.getOrNull(found)
})

export const restartServe = Effect.fn('serve restart command')(function* (options: { readonly open: boolean; readonly sameBinary: boolean }) {
  const out = yield* Output
  const settings = yield* CliSettings
  const home = yield* served.home
  const live = yield* served.liveServer(home)
  if (Option.isNone(live))
    return yield* cliErrors.failure(
      'no `mao serve` is running for this home, so there is nothing to restart',
      'Start one with `mao serve`; under a service manager, `mao serve install --now`.',
      'server_unreachable',
    )
  const previousVersion = yield* serverVersion(live.value)
  const started: ServeRestarted = yield* options.sameBinary
    ? thinServerTarget({ url: live.value.url }).pipe(
        Effect.flatMap(target =>
          Option.isSome(target)
            ? ServerCalls.rendered(target.value, serveRestart, {})
            : cliErrors.failure(
                'could not resolve credentials for the running server',
                'Check this home’s server.tokens, or run `mao serve restart` without --same-binary.',
              ),
        ),
      )
    : startSuccessor({ home, url: live.value.url, previousPid: live.value.pid, hot: live.value.hot, ownerPipe: false }).pipe(
        Effect.mapError(cliErrors.renderError),
      )
  const within = yield* readyWithin
  const ready = yield* nextServer({ home, pid: started.nextPid }).pipe(
    Effect.repeat({ schedule: Schedule.spaced('250 millis'), while: state => state === 'booting' }),
    Effect.timeoutOption(within),
    Effect.map(Option.getOrUndefined),
  )
  // The running server takes its port back from a successor that died, so the person learns it at once, not in 2 minutes.
  if (ready === 'gone')
    return yield* cliErrors.failure(
      `the next \`mao serve\` (pid ${String(started.nextPid)}) stopped before it served ${started.url}; pid ${String(started.previousPid)} keeps serving`,
      `Read why in ${started.log}, fix what it reports, then run \`mao serve restart\` again.`,
    )
  if (ready === undefined || ready === 'booting')
    return yield* cliErrors.failure(
      `the next \`mao serve\` (pid ${String(started.nextPid)}) did not serve ${started.url} within ${Duration.format(within)}; pid ${String(started.previousPid)} keeps serving`,
      `Read why in ${started.log}, fix what it reports, or raise server.restartReadyMs (\`mao config set server.restartReadyMs 300000\`), then run \`mao serve restart\` again.`,
    )
  const nextVersion = yield* serverVersion(ready)
  const link = yield* loginLinkFor(home)
  if (settings.json) {
    yield* out.line(
      JSON.stringify({ previousPid: started.previousPid, nextPid: started.nextPid, url: started.url, log: started.log, previousVersion, nextVersion }),
    )
  } else {
    yield* out.line(`restarted ${started.url}: pid ${String(started.nextPid)} serves it now`)
    yield* out.line(`version: ${previousVersion ?? 'unknown'} → ${nextVersion ?? 'unknown'}`)
    yield* out.line(`pid ${String(started.previousPid)} finishes the turns it drives, then exits; its log is ${started.log}`)
    if (Option.isSome(link)) yield* out.line(loginLinkLine(link.value))
    else yield* out.status(`web UI: ${started.url} — sign in with: mao web login`)
  }
  if (options.open)
    yield* browserOpen.open({ url: Option.match(link, { onNone: () => started.url, onSome: each => each.link }), asked: true }).pipe(Effect.asVoid)
})
