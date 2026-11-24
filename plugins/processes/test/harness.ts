import { NodeServices } from '@effect/platform-node'
import { type InvokeError, type KernelShape, makeKernel } from '@maocode/kernel'
import { Clock, Duration, Effect, FileSystem, Path } from 'effect'
import { processesLogs, processesShutdown, type ProcessesError as ProcessesFailure } from '../src/contracts.ts'
import { processesPlugin } from '../src/index.ts'

/** A fresh installation home per test: the supervisor, its database and its logs all live under it. */
export const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'processes-home-' })
  return { home, fs, path }
}).pipe(Effect.provide(NodeServices.layer))

/** A kernel that loads the plugin against `home`, as a harness entry point would. */
export const kernelWith = (home: string) => makeKernel([processesPlugin({ home })]).pipe(Effect.provide(NodeServices.layer))

/** Stops every process and the supervisor; used as test cleanup whether the body passed or not. */
export const shutdown = (kernel: KernelShape) => kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore)

export const dispose = (kernel: KernelShape) => shutdown(kernel)

/** Writes a script the supervisor runs with `node`, so a test needs no shell quoting. */
export const script = (body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'processes-script-' })
    const file = path.join(directory, 'process.mjs')
    yield* fs.writeFileString(file, body)
    return { file, directory }
  }).pipe(Effect.provide(NodeServices.layer))

/** The command line that runs `file` with the same Node the tests run on. */
export const nodeCommand = (file: string): string => `'${globalThis.process.execPath}' '${file}'`

/** Polls `processes.logs` until the log contains `needle`, or the deadline passes. */
export const waitForLog = (kernel: KernelShape, name: string, needle: string, timeoutMs = 10_000): Effect.Effect<boolean, ProcessesFailure | InvokeError> =>
  Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
    const attempt: Effect.Effect<boolean, ProcessesFailure | InvokeError> = Effect.gen(function* () {
      const logs = yield* kernel.invoke(processesLogs, { name, tail: 200 })
      if (logs.text.includes(needle)) return true
      if ((yield* Clock.currentTimeMillis) >= deadline) return false
      yield* Effect.sleep(Duration.millis(50))
      return yield* attempt
    })
    return yield* attempt
  })
