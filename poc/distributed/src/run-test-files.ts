import { Effect, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import type { TestResult } from './protocol.ts'

const outputLimit = 2_000

/** Interleaved stdout and stderr, decoded and capped; the pipe keeps draining past the cap so the child never blocks. */
const collectOutput = (output: Stream.Stream<Uint8Array, unknown>) =>
  output.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => '',
      (collected, chunk) => (collected.length < outputLimit ? collected + chunk : collected),
    ),
    Effect.orElseSucceed(() => ''),
  )

const runTestFile = (input: {
  readonly directory: string
  readonly path: string
  readonly ranOn: string
}): Effect.Effect<TestResult, never, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const startedAt = performance.now()
      const result = (exitCode: number, output: string): TestResult => ({
        path: input.path,
        exitCode,
        output,
        durationMs: performance.now() - startedAt,
        ranOn: input.ranOn,
      })
      const spawned = yield* Effect.result(ChildProcess.make(process.execPath, [input.path], { cwd: input.directory, stdin: 'ignore' }))
      if (spawned._tag === 'Failure') return result(127, spawned.failure.message)
      const handle = spawned.success
      const [output, exitCode] = yield* Effect.all([collectOutput(handle.all), Effect.orElseSucceed(handle.exitCode, () => 1)], { concurrency: 2 })
      return result(exitCode, output.trim().slice(0, outputLimit))
    }),
  )

/** Runs each test file as its own `node` process inside `directory`. Used by the coordinator (local placement) and by workers. */
export const runTestFiles = Effect.fn('tests run-files')(function* (input: {
  readonly directory: string
  readonly paths: ReadonlyArray<string>
  readonly slots: number
  readonly ranOn: string
}) {
  yield* Effect.annotateCurrentSpan({ files: input.paths.length, slots: input.slots, ranOn: input.ranOn })
  return yield* Effect.forEach(input.paths, path => runTestFile({ directory: input.directory, path, ranOn: input.ranOn }), {
    concurrency: input.slots,
  })
})
