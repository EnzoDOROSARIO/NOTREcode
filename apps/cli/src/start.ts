import { NodeServices } from '@effect/platform-node'
import { Host, silenceWarnings } from '@maocode/host'
import { Cause, Config, Console, Effect, Exit, Fiber, Layer, Option, Stdio, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { runMain } from './cli.ts'
import { errorCodes } from './errors.ts'
import { stdioOutput } from './output.ts'

const variable = (name: string) =>
  Effect.gen(function* () {
    return Option.getOrElse(yield* Config.option(Config.String(name)), () => '')
  }).pipe(Effect.orElseSucceed(() => ''))

/**
 * Ctrl-C interrupts the command: an in-flight turn is interrupted through `agent.interrupt` and waited for (its
 * finalizer), then the process exits 130. The listener is gone after the first signal, so a second Ctrl-C gets Node's
 * default and leaves at once. The REPL reads keys in raw mode, so its Ctrl-C is a key press it handles itself.
 */
const interruptOnSignal = (command: Fiber.Fiber<number>) =>
  Effect.gen(function* () {
    const host = yield* Host
    yield* Stream.merge(host.onSignal('SIGINT'), host.onSignal('SIGTERM')).pipe(
      Stream.take(1),
      Stream.runForEach(() => Console.error('interrupting… (Ctrl-C again to quit now)').pipe(Effect.andThen(Effect.forkDetach(Fiber.interrupt(command))))),
    )
  })

/** Everything before a command is dispatched. A failure here is a boot failure: the last-known-good fallback may run. */
const boot = Effect.gen(function* () {
  // node:sqlite emits an ExperimentalWarning on every call; a CLI must not print it.
  yield* silenceWarnings(warning => warning.name === 'ExperimentalWarning' && warning.message.includes('SQLite'))
  const stdio = yield* Stdio.Stdio
  const args = yield* stdio.args
  // Only the build `mao-lkg` started does any work here (it compares itself with the installation's data).
  if ((yield* variable('MAOCODE_LKG_ID')) !== '')
    yield* Effect.flatMap(
      Effect.promise(() => import('./lkg/launcher.ts')),
      module => module.warnWhenDataIsNewer,
    )
  return {
    args,
    environment: {
      stdoutIsTerminal: yield* stdio.stdoutIsTerminal,
      noColor: (yield* variable('NO_COLOR')) !== '',
      dumbTerminal: (yield* variable('TERM')) === 'dumb',
    },
  }
})

const main = (onBootFailure: (error: unknown) => void) =>
  Effect.gen(function* () {
    const host = yield* Host
    const booted = yield* Effect.exit(boot)
    if (Exit.isFailure(booted)) return onBootFailure(Cause.squash(booted.cause))
    const command = yield* runMain(booted.value.args, { environment: booted.value.environment }).pipe(Effect.forkChild)
    yield* interruptOnSignal(command).pipe(Effect.forkChild({ startImmediately: true }))
    const exit = yield* Fiber.await(command)
    if (Exit.isSuccess(exit)) return yield* host.setExitCode(exit.value)
    if (Cause.hasInterruptsOnly(exit.cause)) return yield* host.setExitCode(errorCodes.cancelled)
    yield* Console.error(`error: ${Cause.pretty(exit.cause)}`)
    yield* host.setExitCode(1)
  })

/** Runs the CLI on the process's own stdio. `main.ts` loads this module lazily, so a load failure is a boot failure too. */
export const start = (options: { readonly onBootFailure: (error: unknown) => void }) => {
  const platform = NodeServices.layer
  Effect.runFork(main(options.onBootFailure).pipe(Effect.provide(Layer.mergeAll(platform, FetchHttpClient.layer, stdioOutput.pipe(Layer.provide(platform))))))
}
