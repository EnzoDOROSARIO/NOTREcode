import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `unit_tests` in `land-git.sh` starts the floor (the tree guards and the line's own test files) beside the selection and
 * the other hosts' shards beside the floor. The stub's fake selector, shard and Vitest wait for each other, so a lander
 * that runs them one after the other fails it.
 */
const timeout = 60_000
const stub = new URL('./floor-early-stub.sh', import.meta.url).pathname

describe('floor-early', () => {
  it.effect(
    'starts the floor and the shards at once, and refuses a red in any of them',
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
