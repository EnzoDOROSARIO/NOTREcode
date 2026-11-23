import { Kernel, makeKernel } from '@maocode/kernel'
import { Cause, Config, Effect, Exit, FileSystem, type Layer, Path } from 'effect'
import { runCommand } from './commands.ts'
import { makeThreadsPlugin, type SqliteLayer } from './threads-plugin.ts'

/** Runs one CLI invocation; the entry point supplies the runtime's platform services and SQLite driver. */
export const main = async (options: {
  readonly platform: Layer.Layer<FileSystem.FileSystem | Path.Path>
  readonly sqlite: SqliteLayer
  readonly importedAt: number
}) => {
  // node:sqlite still emits an ExperimentalWarning on Node 24; a CLI must not print it on every call.
  const [defaultWarningListener] = process.listeners('warning')
  if (defaultWarningListener !== undefined) {
    process.off('warning', defaultWarningListener)
    process.on('warning', warning => {
      if (warning.name === 'ExperimentalWarning' && warning.message.includes('SQLite')) return
      defaultWarningListener(warning)
    })
  }

  let kernelReadyAt = 0
  const program = Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* Config.NonEmptyString('MAO_HOME').pipe(
        Config.orElse(() => Config.map(Config.NonEmptyString('HOME'), userHome => path.join(userHome, '.maocode-poc'))),
      )
      yield* fs.makeDirectory(home, { recursive: true })
      const kernel = yield* makeKernel([makeThreadsPlugin({ databasePath: path.join(home, 'threads.db'), sqlite: options.sqlite })])
      kernelReadyAt = performance.now()
      return yield* Effect.provideService(runCommand(process.argv.slice(2)), Kernel, kernel)
    }),
  )

  const exit = await Effect.runPromiseExit(Effect.provide(program, options.platform))
  const commandDoneAt = performance.now()
  if (Exit.isSuccess(exit)) {
    if (exit.value.length > 0) process.stdout.write(`${exit.value.join('\n')}\n`)
  } else {
    const error = Cause.squash(exit.cause)
    const hint = typeof error === 'object' && error !== null && 'hint' in error ? `\nhint: ${String(error.hint)}` : ''
    process.stderr.write(`error: ${error instanceof Error ? error.message : Cause.pretty(exit.cause)}${hint}\n`)
    process.exitCode = 1
  }
  if (process.env['MAO_PROFILE'] === '1') {
    const profile = { importedAt: options.importedAt, kernelReadyAt, commandDoneAt, rssBytes: process.memoryUsage().rss }
    process.stderr.write(`mao-profile ${JSON.stringify(profile)}\n`)
  }
}
