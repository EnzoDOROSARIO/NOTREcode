import { spawn } from 'node:child_process'
import { Effect } from 'effect'
import type { TestResult } from './protocol.ts'

const outputLimit = 2_000

const runTestFile = (input: { readonly directory: string; readonly path: string; readonly ranOn: string }): Effect.Effect<TestResult> =>
  Effect.callback<TestResult>((resume, signal) => {
    const startedAt = performance.now()
    const child = spawn(process.execPath, [input.path], { cwd: input.directory, signal, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const append = (chunk: Buffer) => {
      if (output.length < outputLimit) output += chunk.toString('utf8')
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.on('error', error => {
      if (signal.aborted) return
      resume(Effect.succeed({ path: input.path, exitCode: 127, output: String(error), durationMs: performance.now() - startedAt, ranOn: input.ranOn }))
    })
    child.on('close', code =>
      resume(
        Effect.succeed({
          path: input.path,
          exitCode: code ?? 1,
          output: output.trim().slice(0, outputLimit),
          durationMs: performance.now() - startedAt,
          ranOn: input.ranOn,
        }),
      ),
    )
  })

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
