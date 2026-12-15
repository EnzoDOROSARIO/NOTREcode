import { Duration, Effect, Fiber, Option, Ref, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** How much of a child's stderr the probe keeps: enough for a stack trace and its last lines, not an unbounded buffer. */
export const stderrTailLimit = 8_192

/** How long an exited child's pipe may take to flush its last line before the probe reports what it already holds. */
const drainGrace = '2 seconds'

/**
 * Starts a long-running command, waits for the first stdout line matching `ready`, then stops it (closing the scope kills
 * the child). `ready` is `None` when the child exited or `timeout` passed first; `stderr` holds what it printed by then,
 * drained as it arrives into a bounded tail — a living child never closes its pipe, so waiting for the end of stderr
 * would report nothing at exactly the moment the diagnostic matters.
 */
export const untilReadyLine = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>>
  readonly ready: RegExp
  readonly timeout?: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(
        ChildProcess.make(options.command, [...options.args], { cwd: options.cwd, env: { ...options.env }, extendEnv: true, stdin: 'ignore' }),
      )
      const tail = yield* Ref.make('')
      const drain = yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach(chunk => Ref.update(tail, kept => (kept + chunk).slice(-stderrTailLimit))),
        Effect.forkScoped,
      )
      const settled = yield* Effect.raceAll([
        child.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter(line => options.ready.test(line)),
          Stream.runHead,
          Effect.map(
            Option.match({
              onSome: (line): Settled => ({ _tag: 'ready', line }),
              // stdout ended without a ready line: the child is gone.
              onNone: (): Settled => ({ _tag: 'exited' }),
            }),
          ),
        ),
        child.exitCode.pipe(Effect.as<Settled>({ _tag: 'exited' })),
        Effect.sleep(options.timeout ?? '60 seconds').pipe(Effect.as<Settled>({ _tag: 'timeout' })),
      ])
      // Ready: the server is still up, so its stderr never ends; report it only when the child is gone.
      if (settled._tag === 'ready') {
        yield* Fiber.interrupt(drain)
        return { ready: Option.some(settled.line), stderr: '' }
      }
      // Exited: the pipe closes, so its last line is still in flight. Alive at the deadline: whatever arrived is the
      // diagnostic, and closing the scope stops the child.
      yield* settled._tag === 'exited'
        ? Fiber.join(drain).pipe(
            Effect.timeoutOption(drainGrace),
            Effect.catchCause(() => Effect.void),
          )
        : Fiber.interrupt(drain)

      return { ready: Option.none<string>(), stderr: yield* Ref.get(tail) }
    }),
  ).pipe(Effect.catch(error => Effect.succeed({ ready: Option.none<string>(), stderr: String(error) })))

type Settled = { readonly _tag: 'ready'; readonly line: string } | { readonly _tag: 'exited' } | { readonly _tag: 'timeout' }
