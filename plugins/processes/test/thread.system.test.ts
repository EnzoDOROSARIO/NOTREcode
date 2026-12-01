import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@maocode/kernel'
import { Effect } from 'effect'
import { processesList, processesRestart, processesStart, processesStop } from '../src/contracts.ts'
import { installation, kernelWith, nodeCommand, script, shutdown } from './harness.ts'

/** Prints `ready` and then waits: the test needs a live child, not output it has to poll for. */
const waiter = 'console.log("ready")\nprocess.stdin.resume()\n'

/** The caller a thread's agent reaches the kernel as, with the thread in its scope. */
const fromThread = (thread: string): Invocation => ({
  participant: { id: 'agent:a', kind: 'agent' },
  scope: { thread },
  correlationId: 'test',
})

/**
 * A system test: the thread is a field the detached supervisor stores, so only a real supervisor proves the record comes
 * back with it — an in-process fake would store whatever the test handed it.
 */
describe('processes started from a thread', () => {
  it.live(
    'a process started from a thread lists under that thread',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const { file, directory } = yield* script(waiter)
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const start = (name: string) => kernel.invoke(processesStart, { name, command: nodeCommand(file), cwd: directory })

            const alpha = yield* start('alpha').pipe(withInvocation(fromThread('t-1')))
            const beta = yield* start('beta').pipe(withInvocation(fromThread('t-2')))
            // No invocation: the person at this process, so no thread.
            const gamma = yield* start('gamma')

            assert.strictEqual(alpha.thread, 't-1')
            assert.strictEqual(beta.thread, 't-2')
            assert.strictEqual(gamma.thread, null)

            assert.deepStrictEqual(
              (yield* kernel.invoke(processesList, { thread: 't-1' })).map(record => record.name),
              ['alpha'],
            )
            assert.deepStrictEqual(
              (yield* kernel.invoke(processesList, {})).map(record => record.name),
              ['alpha', 'beta', 'gamma'],
            )

            // A restart is the same process: it keeps the thread that started it.
            const restarted = yield* kernel.invoke(processesRestart, { name: 'alpha' })
            assert.strictEqual(restarted.thread, 't-1')

            // A reused name belongs to whoever started it this time.
            yield* kernel.invoke(processesStop, { name: 'gamma' })
            const reused = yield* start('gamma').pipe(withInvocation(fromThread('t-2')))
            assert.strictEqual(reused.thread, 't-2')
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )
})
