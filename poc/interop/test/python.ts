import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Layer, Schema, Stream } from 'effect'
import { Digest } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { pythonPaths } from '../src/python-plugins.ts'

/** Platform services every interop test runs with; the code under test only sees the Effect service tags. */
export const platform = Layer.merge(NodeServices.layer, Digest.layerWebCrypto)

/**
 * Each Python spawn costs ~0.5 s wall on this macOS machine (process exec, not interpreter work: `python3 -c pass` is 0.53 s real,
 * 0.03 s CPU) and ~1 s at load average 16, so tests that spawn Python, even once, get this timeout instead of the 2 s default.
 */
export const pythonSpawnTimeout = 5_000

export class PythonFailed extends Schema.TaggedError<PythonFailed>()('PythonFailed', { exitCode: Schema.Number, stderr: Schema.String }) {}

/** Runs a Python script from src/python with the SDK on its path; resolves its stdout. A stdin stream lets the process start before its input exists. */
export const runPython = Effect.fn('python run')(function* (options: {
  readonly args: ReadonlyArray<string>
  readonly stdin?: string | Stream.Stream<string>
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const paths = yield* pythonPaths
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make('python3', [...options.args], {
          cwd: paths.directory,
          env: { PYTHONPATH: paths.directory },
          extendEnv: true,
          stdin: Stream.encodeText(typeof options.stdin === 'string' || options.stdin === undefined ? Stream.make(options.stdin ?? '') : options.stdin),
        }),
      )
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      if (exitCode !== 0) return yield* new PythonFailed({ exitCode, stderr })
      return stdout
    }),
  )
})

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
