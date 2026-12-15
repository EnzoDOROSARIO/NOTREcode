import { Cause, Duration, Effect, Exit, Option, Queue, Ref, Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { PortalRefused } from './contracts.ts'

/**
 * Public links (COMPARISON row 17): the tunnel process behind `portals.publish`. The supervisor owns one child per
 * published portal, and stops it when the portal closes, expires or is unpublished, so a tunnel never outlives the
 * portal it exposes. It also never outlives the generation that started it: every child is a child of the setup scope.
 *
 * The command comes from `portals.publish.command`; `{url}` is replaced with the portal's own loopback URL, so a caller
 * never names a host and a tunnel never points at anything but the portal.
 */

/** The first https origin a tunnel prints: cloudflared prints its URL among its log lines, a fake tunnel on one line. */
const printedUrl = /https:\/\/[^\s"'<>]+/u

/** How long a tunnel gets to print its URL: a command that never does is a misconfiguration, not a slow start. */
const startTimeout = Duration.seconds(30)

const refusal = (message: string, hint: string) => new PortalRefused({ reason: 'invalid', message, hint })

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * A normal end, which nobody needs to hear about: the publish scope closed the fiber (an interruption), or a producer
 * finished its stream and signaled `Cause.Done`, which is how an ended queue reads.
 */
const endedNormally = (cause: Cause.Cause<unknown>): boolean =>
  Cause.hasInterruptsOnly(cause) || cause.reasons.every(reason => Cause.isFailReason(reason) && Cause.isDone(reason.error))

/**
 * What a reader of the tunnel's own output does with the cause that ended it. A normal end stays quiet; anything else
 * is a line that stopped arriving, and a tunnel whose output went quiet looks exactly like one that never printed a URL.
 */
const logUnlessNormalEnd =
  (what: string) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    endedNormally(cause) ? Effect.void : Effect.logWarning(what, cause)

export interface PortalTunnelInput {
  readonly portal: string
  /** The `portals.publish.command` template; `{url}` is the loopback target. */
  readonly command: string
  /** The `http://127.0.0.1:<port>` the tunnel forwards to. */
  readonly target: string
  /** Completes when the portal closed or expired: the tunnel is stopped then, never after it. */
  readonly end: Effect.Effect<void>
}

export const makePortalTunnels = Effect.gen(function* () {
  // A kernel whose host starts no processes (a plugin unit test) still loads: only publishing then names the gap.
  const spawner = Option.getOrUndefined(yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner))
  const generation = yield* Scope.Scope
  const running = yield* Ref.make<ReadonlyMap<string, Scope.Closeable>>(new Map())

  /** Stop one tunnel: idempotent, and safe from the watcher and from `close` at the same time. */
  const stop = (portal: string) =>
    Effect.gen(function* () {
      const taken = yield* Ref.modify(running, current => {
        const scope = current.get(portal)
        if (scope === undefined) return [undefined, current] as const
        const next = new Map(current)
        next.delete(portal)
        return [scope, next] as const
      })
      if (taken !== undefined) yield* Scope.close(taken, Exit.void)
    })

  const start = (input: PortalTunnelInput) =>
    Effect.gen(function* () {
      if (spawner === undefined)
        return yield* refusal(
          'this installation cannot start the tunnel command',
          'Publish from `notre serve` or an agent there: this process hosts no command runner.',
        )
      if (!input.command.includes('{url}'))
        return yield* refusal(
          'portals.publish.command has no {url} placeholder, so the tunnel would not know what to expose',
          'Set `portals.publish.command` to a command that names the portal with `{url}`, for example `cloudflared tunnel --url {url}`.',
        )
      if ((yield* Ref.get(running)).has(input.portal))
        return yield* refusal(
          `the portal ${input.portal} already has a public link`,
          'Unpublish it first if that tunnel points somewhere else: `notre portals unpublish <id> --confirm`.',
        )

      const scope = yield* Scope.fork(generation)
      const publicUrl = yield* Effect.gen(function* () {
        const handle = yield* spawner
          .spawn(
            ChildProcess.make(input.command.replaceAll('{url}', input.target), {
              extendEnv: true,
              shell: true,
              stdin: 'ignore',
              forceKillAfter: '2 seconds',
            }),
          )
          .pipe(
            Effect.mapError(error =>
              refusal(
                `the tunnel command could not start: ${describe(error)}`,
                'Install the tunnel command, or fix `portals.publish.command`, then publish again.',
              ),
            ),
          )
        // The URL arrives on the child's own lines; keep draining after it, or a chatty tunnel blocks on a full pipe.
        const printed = yield* Queue.unbounded<string>()
        yield* handle.all.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runForEach(line => {
            const match = printedUrl.exec(line)
            return match === null ? Effect.void : Queue.offer(printed, match[0])
          }),
          Effect.ignore,
          Effect.forkScoped,
        )
        const first = yield* Effect.raceFirst(
          Queue.take(printed).pipe(Effect.map(url => ({ _tag: 'url' as const, url }))),
          handle.exitCode.pipe(
            Effect.as({ _tag: 'exit' as const }),
            Effect.catchCause(cause =>
              Effect.andThen(logUnlessNormalEnd('the tunnel process exit code could not be read')(cause), Effect.succeed({ _tag: 'exit' as const })),
            ),
          ),
        ).pipe(Effect.timeoutOption(startTimeout))
        if (Option.isNone(first))
          return yield* refusal(
            `the tunnel command printed no public URL within ${Duration.format(startTimeout)}`,
            'Run `portals.publish.command` yourself and check that it prints the https URL it exposes, then publish again.',
          )
        if (first.value._tag === 'exit')
          return yield* refusal(
            'the tunnel command exited before it printed a public URL',
            'Run `portals.publish.command` yourself: it must print the https URL it exposes and keep running.',
          )

        return first.value.url
      }).pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void).pipe(Effect.ignore)),
      )

      yield* Ref.update(running, current => new Map(current).set(input.portal, scope))
      // A published portal is exposed until it is closed, expired or unpublished: the tunnel never outlives it. The
      // watcher belongs to this generation, so the child scope it closes is never its own.
      yield* input.end.pipe(Effect.andThen(stop(input.portal)), Effect.ignore, Effect.forkScoped, Scope.provide(generation))

      return { publicUrl }
    })

  return { start, stop }
})
