#!/usr/bin/env node
import { NodeServices } from '@effect/platform-node'
import { Cause, Effect, Exit, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { runCli } from './cli.ts'
import { cliErrors } from './errors.ts'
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

/** A handler's typed failure is rendered here; a CliError (parse, help) was already presented by `Command.run`. */
const report = (error: unknown) => {
  if (cliErrors.isCliFailure(error)) globalThis.process.stderr.write(`error: ${error.message}\nhint: ${error.hint}\n`)
  globalThis.process.exitCode = 1
}

const main = async () => {
  quietSqliteWarning()
  const platform = NodeServices.layer
  const program = runCli(globalThis.process.argv.slice(2)).pipe(Effect.catch(error => Effect.sync(() => report(error))))
  const exit = await Effect.runPromiseExit(
    program.pipe(Effect.provide(Layer.mergeAll(platform, FetchHttpClient.layer, stdioOutput.pipe(Layer.provide(platform))))),
  )
  if (Exit.isFailure(exit)) {
    globalThis.process.stderr.write(`error: ${Cause.pretty(exit.cause)}\n`)
    globalThis.process.exitCode = 1
  }
}

await main()
