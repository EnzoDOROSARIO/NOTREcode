import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `static-steps.ts` runs the gate's six static steps in parallel, keeps each step's log and exit code apart, and lists
 * the findings as the step-annotated rows a base-status record stores (M3). The shell stub carries a fake `node` and
 * the real parser is covered by static-diff.test.ts.
 */
const timeout = 60_000
const stub = new URL('./static-steps-stub.sh', import.meta.url).pathname

describe('static-steps', () => {
  it.effect(
    'runs the six steps apart, takes the annotated findings from static-diff-main and reports an unreadable step as unknown',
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
