import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, silenceWarnings } from '@maocode/host'
import { Cause, Config, Console, Effect, Exit, Fiber, Layer, Option, Stdio, Stream } from 'effect'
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
 *
 * `quiet` is a command a service manager stops (`mao serve`): no Ctrl-C prompt, since nobody typed it and stdin is not a
 * terminal under systemd.
 */
const interruptOnSignal = (command: Fiber.Fiber<number>, options: { readonly quiet: boolean }) =>
  Effect.gen(function* () {
    const host = yield* Host
    const interrupt = Effect.forkDetach(Fiber.interrupt(command))
    yield* Stream.merge(host.onSignal('SIGINT'), host.onSignal('SIGTERM')).pipe(
      Stream.take(1),
      Stream.runForEach(() => (options.quiet ? interrupt : Console.error('interrupting… (Ctrl-C again to quit now)').pipe(Effect.andThen(interrupt)))),
    )
  })

/**
 * Commands a service manager stops with SIGTERM/SIGINT: the stop is a successful shutdown, not an interrupt (130). Without
 * this, every `systemctl --user stop` and `restart` of `mao serve` exits 130 and systemd marks the unit failed (F4).
 */
const stopsOnSignal = (args: ReadonlyArray<string>): boolean => args[0] === 'serve'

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
    // A service stop reaches the command as an interrupt either way; `stopsOnSignal` then reports it as success.
    const stops = stopsOnSignal(booted.value.args)
    yield* interruptOnSignal(command, { quiet: stops }).pipe(Effect.forkChild({ startImmediately: true }))
    const exit = yield* Fiber.await(command)
    if (Exit.isSuccess(exit)) return yield* host.setExitCode(exit.value)
    if (Cause.hasInterruptsOnly(exit.cause)) return yield* host.setExitCode(stops ? 0 : errorCodes.cancelled)
    yield* Console.error(`error: ${Cause.pretty(exit.cause)}`)
    yield* host.setExitCode(1)
  })

/** Runs the CLI on the process's own stdio. `main.ts` loads this module lazily, so a load failure is a boot failure too. */
export const start = (options: { readonly onBootFailure: (error: unknown) => void }) => {
  const platform = NodeServices.layer
  Effect.runFork(main(options.onBootFailure).pipe(Effect.provide(Layer.mergeAll(platform, stdioOutput.pipe(Layer.provide(platform))))))
}
