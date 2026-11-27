import { assert, it } from '@effect/vitest'
import { Deferred, Effect, Fiber } from 'effect'
import { startCluster, live } from '../../../plugins/fleet/test/cluster.ts'
import { runOnWorker } from '../runner.ts'

it.live(
  'forwards fleet output before exit and preserves a failed program’s exit status',
  () =>
    live(
      Effect.gen(function* () {
        const cluster = yield* startCluster({ workers: 1 })
        const ready = yield* Deferred.make<void>()
        const output: string[] = []
        const fiber = yield* Effect.forkScoped(
          runOnWorker({
            kernel: cluster.kernel,
            command: {
              workerId: 'worker-1',
              binary: process.execPath,
              args: ['-e', 'process.stdout.write("ready\\n"); process.stderr.write("failure\\n"); process.exitCode = 7'],
            },
            stdout: text => Deferred.succeed(ready, undefined).pipe(Effect.andThen(Effect.sync(() => output.push(text))), Effect.asVoid),
            stderr: text => Effect.sync(() => void output.push(text)),
          }),
        )
        yield* Deferred.await(ready)
        const result = yield* Fiber.join(fiber)
        assert.equal(result.exitCode, 7)
        assert.equal(result.worker, 'worker-1')
        assert.include(output.join(''), 'ready')
        assert.include(result.summary.join('\n'), 'failure')
      }),
    ),
  // A real loopback worker plus a real child process.
  15_000,
)
