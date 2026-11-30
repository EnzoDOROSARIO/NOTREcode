import { Deferred, type Duration, Effect, Option, Queue, Ref, type Scope, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { type Callbacks, type LanguagePluginFault, type Transport, Bind } from './bind.ts'
import { type CallExit, decodePluginFrame, encodeHostFrame, type Hello, type HostFrame, type PluginFrame, protocolVersion } from './protocol.ts'

const keepTail = (limit: number) => {
  let text = ''
  return {
    push: (chunk: string) => {
      text = (text + chunk).slice(-limit)
    },
    lines: () => text.trim().split('\n').slice(-6).join(' | '),
  }
}

/** The Effect logger a plugin's own log level maps to, so a plugin's `log` frames keep its severity. */
const loggers = {
  debug: Effect.logDebug,
  info: Effect.logInfo,
  warning: Effect.logWarning,
  error: Effect.logError,
} satisfies Readonly<Record<'debug' | 'info' | 'warning' | 'error', (message: string) => Effect.Effect<void>>>

export interface StdioStart {
  readonly plugin: string
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly readyTimeout: Duration.Input
}

/**
 * Starts a plugin process speaking JSON lines (`protocol.ts`) for the lifetime of the current scope: it writes `hello`,
 * then answers `invoke` frames and may `call` the kernel while one runs. Closing the scope ends its stdin; the spawner
 * then stops it (SIGTERM, SIGKILL after a second). A crash fails its pending calls and every later one.
 */
export const startStdio = (
  options: StdioStart,
): Effect.Effect<{ readonly hello: Hello; readonly transport: Transport; readonly pid: number }, LanguagePluginFault, Scope.Scope> =>
  Effect.gen(function* () {
    const plugin = options.plugin
    const handle = yield* options.spawner
      .spawn(ChildProcess.make(options.command, [...options.args], { cwd: options.cwd, env: { ...options.env }, extendEnv: false, forceKillAfter: '1 second' }))
      .pipe(
        Effect.mapError(error =>
          Bind.fault(
            plugin,
            `its process (${options.command}) could not start: ${error.message}`,
            `Install ${options.command} or fix the command in the plugin's manifest.`,
          ),
        ),
      )
    // audit-justified unbounded-queue: one frame per call the kernel routes to this plugin, bounded by its callers
    const outbox = yield* Queue.unbounded<string>()
    yield* Stream.fromQueue(outbox).pipe(
      Stream.map(line => `${line}\n`),
      Stream.encodeText,
      Stream.run(handle.stdin),
      Effect.ignore,
      Effect.forkScoped,
    )
    const send = (frame: HostFrame) => Queue.offer(outbox, encodeHostFrame(frame))
    const stderr = keepTail(4_000)
    yield* handle.stderr.pipe(
      Stream.decodeText,
      Stream.runForEach(chunk => Effect.sync(() => stderr.push(chunk))),
      Effect.ignore,
      Effect.forkScoped,
    )

    const hello = yield* Deferred.make<Hello, LanguagePluginFault>()
    const crashed = yield* Ref.make<Option.Option<LanguagePluginFault>>(Option.none())
    const pending = new Map<number, Deferred.Deferred<CallExit>>()
    const runs = new Map<number, Callbacks>()
    let nextId = 0

    const onFrame = (frame: PluginFrame): Effect.Effect<void, never, Scope.Scope> => {
      switch (frame.t) {
        case 'hello': {
          const { t: _, ...document } = frame
          return Effect.asVoid(Deferred.succeed(hello, document))
        }
        case 'result':
        case 'error':
        case 'fault': {
          const waiting = pending.get(frame.id)
          if (waiting === undefined) return Effect.void
          const exit: CallExit =
            frame.t === 'result'
              ? { _tag: 'Success', value: frame.value }
              : frame.t === 'error'
                ? { _tag: 'Failure', error: frame.error }
                : { _tag: 'Fault', message: frame.message, ...(frame.hint === undefined ? {} : { hint: frame.hint }) }
          return Effect.asVoid(Deferred.succeed(waiting, exit))
        }
        case 'call': {
          const callbacks = frame.run === undefined ? undefined : runs.get(frame.run)
          const reply =
            callbacks === undefined
              ? Effect.succeed({ error: { _tag: 'Defect', message: 'a kernel call must name the invoke it belongs to (run), and that invoke must still run' } })
              : callbacks({ operation: frame.operation, input: frame.input })
          return Effect.asVoid(Effect.forkScoped(Effect.flatMap(reply, answer => send({ t: 'reply', id: frame.id, ...answer }))))
        }
        case 'log': {
          const message = `plugin ${plugin}: ${frame.message}`
          return loggers[frame.level](message)
        }
      }
    }

    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line =>
        decodePluginFrame(line).pipe(
          Effect.flatMap(onFrame),
          Effect.catch(error => Effect.logWarning(`plugin ${plugin} wrote a line that is not a protocol frame: ${error.message.slice(0, 300)}`)),
        ),
      ),
      Effect.ignore,
      Effect.andThen(
        Effect.gen(function* () {
          const code = yield* Effect.option(handle.exitCode)
          const crash = Bind.fault(plugin, `its process exited${Option.isSome(code) ? ` with code ${code.value}` : ''}: ${stderr.lines() || 'no output'}`)
          yield* Ref.set(crashed, Option.some(crash))
          yield* Deferred.fail(hello, crash)
          for (const waiting of pending.values()) yield* Deferred.succeed(waiting, { _tag: 'Fault', message: crash.reason, hint: crash.hint })
        }),
      ),
      Effect.forkScoped,
    )

    const document = yield* Deferred.await(hello).pipe(
      Effect.timeoutOrElse({
        duration: options.readyTimeout,
        orElse: () =>
          Effect.fail(
            Bind.fault(
              plugin,
              `it wrote no hello within ${String(options.readyTimeout)}${stderr.lines() === '' ? '' : `: ${stderr.lines()}`}`,
              `Make ${plugin} print its hello line (protocol ${protocolVersion}) on start.`,
            ),
          ),
      }),
    )

    const transport: Transport = {
      call: request =>
        Effect.gen(function* () {
          const crash = yield* Ref.get(crashed)
          if (Option.isSome(crash)) return { _tag: 'Fault', message: crash.value.reason, hint: crash.value.hint } satisfies CallExit
          const id = ++nextId
          const done = Deferred.makeUnsafe<CallExit>()
          pending.set(id, done)
          runs.set(id, request.callbacks)
          yield* send({ t: 'invoke', id, contribution: request.contribution.name, payload: request.payload, invocation: request.invocation })
          return yield* Deferred.await(done).pipe(
            Effect.onInterrupt(() => send({ t: 'cancel', id })),
            Effect.ensuring(Effect.sync(() => (pending.delete(id), runs.delete(id)))),
          )
        }),
    }
    return { hello: document, transport, pid: handle.pid }
  }).pipe(Effect.withSpan('language plugin spawn', { attributes: { plugin: options.plugin, command: options.command } }))
