#!/usr/bin/env node
import { NodeServices } from '@effect/platform-node'
import { Cause, Effect, Exit, Fiber, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { runMain } from './cli.ts'
import { errorCodes } from './errors.ts'
import { stdioOutput } from './output.ts'

/** node:sqlite emits an ExperimentalWarning on every call; a CLI must not print it. */
const quietSqliteWarning = () => {
  const [defaultListener] = globalThis.process.listeners('warning')
  if (defaultListener === undefined) return
  globalThis.process.off('warning', defaultListener)
  globalThis.process.on('warning', warning => {
    if (warning.name === 'ExperimentalWarning' && warning.message.includes('SQLite')) return
    defaultListener(warning)
  })
}

const main = async () => {
  quietSqliteWarning()
  const env = globalThis.process.env
  const platform = NodeServices.layer
  const program = runMain(globalThis.process.argv.slice(2), {
    environment: {
      stdoutIsTerminal: globalThis.process.stdout.isTTY === true,
      noColor: env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '',
      dumbTerminal: env['TERM'] === 'dumb',
    },
  }).pipe(Effect.provide(Layer.mergeAll(platform, FetchHttpClient.layer, stdioOutput.pipe(Layer.provide(platform)))))
  const fiber = Effect.runFork(program)
  // Ctrl-C interrupts the command: an in-flight turn is interrupted through `agent.interrupt` and waited for (its
  // finalizer), then the process exits 130. A second Ctrl-C leaves at once. The REPL reads keys in raw mode, so its
  // Ctrl-C is a key press it handles itself, not this signal.
  let interrupted = false
  const onSignal = () => {
    if (interrupted) globalThis.process.exit(errorCodes.cancelled)
    interrupted = true
    globalThis.process.stderr.write('interrupting… (Ctrl-C again to quit now)\n')
    Effect.runFork(Fiber.interrupt(fiber))
  }
  globalThis.process.on('SIGINT', onSignal)
  globalThis.process.on('SIGTERM', onSignal)
  const exit = await Effect.runPromise(Fiber.await(fiber))
  globalThis.process.off('SIGINT', onSignal)
  globalThis.process.off('SIGTERM', onSignal)
  if (Exit.isSuccess(exit)) {
    globalThis.process.exitCode = exit.value
    return
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    globalThis.process.exitCode = errorCodes.cancelled
    return
  }
  globalThis.process.stderr.write(`error: ${Cause.pretty(exit.cause)}\n`)
  globalThis.process.exitCode = 1
}

await main()
