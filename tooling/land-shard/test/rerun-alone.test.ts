import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `rerun-alone.ts` and the lander's `triage` against the fake fleet: the least-loaded host reruns a load-only failure,
 * a test red on every try stays red after a second host runs only what is left, an unreachable host is skipped, no
 * completed run exits 75, and the lander writes which host reran a flake or a real red. The shell stub carries the
 * cases and the fake `ssh`, `rsync` and `pnpm`.
 */
const timeout = 90_000
const stub = new URL('./rerun-alone-stub.sh', import.meta.url).pathname

describe('rerun-alone', () => {
  it.effect(
    'reruns new reds alone on the least-loaded fleet host, and triages a flake apart from a real red',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const handle = yield* spawner.spawn(
            ChildProcess.make('bash', [stub], {
              stdin: 'ignore',
              stdout: 'pipe',
              stderr: 'pipe',
              extendEnv: true,
            }),
          )
          const [code, stdout, stderr] = yield* Effect.all(
            [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
            { concurrency: 'unbounded' },
          )
          assert.strictEqual(Number(code), 0, `${stdout}\n${stderr}`)
          assert.match(stdout, /pass=[1-9]\d* fail=0/u)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )
})
