import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { processesList, processesLogs, processesRestart, processesStart, processesStop } from '../src/contracts.ts'
import { installation, kernelWith, nodeCommand, script, shutdown } from './harness.ts'

/** Prints `ready` and then stays alive: the test needs a live child, not output it has to poll for. */
const waiter = 'console.log("ready")\nsetInterval(() => {}, 1000)\n'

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

            // A person names the thread a dev server is for: it lists under that thread, as if the thread had started it.
            const named = yield* kernel.invoke(processesStart, { name: 'delta', command: nodeCommand(file), cwd: directory, thread: 't-3' })
            assert.strictEqual(named.thread, 't-3')
            assert.deepStrictEqual(
              (yield* kernel.invoke(processesList, { thread: 't-3' })).map(record => record.name),
              ['delta'],
            )
            // A thread's own call never names another thread: it could adopt that thread's live process.
            const crossed = yield* Effect.flip(
              kernel
                .invoke(processesStart, { name: 'epsilon', command: nodeCommand(file), cwd: directory, thread: 't-2' })
                .pipe(withInvocation(fromThread('t-1'))),
            )
            assert.strictEqual(crossed._tag, 'ProcessStartFailed')
            assert.notInclude(
              (yield* kernel.invoke(processesList, {})).map(record => record.name),
              'epsilon',
            )
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )

  it.live(
    'a thread cannot adopt another thread’s live process name',
    () =>
      Effect.gen(function* () {
        const { home } = yield* installation
        const { file, directory } = yield* script(waiter)
        const kernel = yield* kernelWith(home)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const start = (name: string, command: string) => kernel.invoke(processesStart, { name, command, cwd: directory })

            const mine = yield* start('qa-dev', nodeCommand(file)).pipe(withInvocation(fromThread('t-a')))
            assert.strictEqual(mine.thread, 't-a')

            // Another thread naming the same process is not the idempotent retry this operation promises: it would hand
            // back a child, a pid and a log that thread never started.
            const refusal = yield* Effect.flip(start('qa-dev', 'exit 1').pipe(withInvocation(fromThread('t-b'))))
            assert.strictEqual(refusal._tag, 'ProcessStartFailed')
            if (refusal._tag !== 'ProcessStartFailed') return
            assert.strictEqual(refusal.name, 'qa-dev')
            // The caller's own command is all it may see: never the live row's command, log or pid.
            assert.strictEqual(refusal.command, 'exit 1')
            assert.notInclude(`${refusal.message} ${refusal.hint}`, 't-a')
            assert.notInclude(`${refusal.message} ${refusal.hint}`, file)
            assert.notInclude(`${refusal.message} ${refusal.hint}`, mine.log)

            // Nothing about the live row moved, and no second child was recorded.
            const records = yield* kernel.invoke(processesList, {})
            assert.deepStrictEqual(
              records.map(record => record.name),
              ['qa-dev'],
            )
            const [kept] = records
            assert.strictEqual(kept?.thread, 't-a')
            assert.strictEqual(kept?.pid, mine.pid)
            assert.strictEqual(kept?.command, mine.command)
            assert.strictEqual(kept?.log, mine.log)
            assert.strictEqual(kept?.startedAt, mine.startedAt)
            assert.strictEqual(kept?.status, 'running')
            assert.include((yield* kernel.invoke(processesLogs, { name: 'qa-dev', tail: 20 })).text, 'ready')

            // The owner thread keeps the idempotent retry it always had.
            const again = yield* start('qa-dev', 'exit 1').pipe(withInvocation(fromThread('t-a')))
            assert.strictEqual(again.startedAt, mine.startedAt)
            assert.strictEqual(again.pid, mine.pid)

            // A name with no thread belongs to the installation, so any thread may still adopt it.
            yield* start('shared', nodeCommand(file))
            const adopted = yield* start('shared', nodeCommand(file)).pipe(withInvocation(fromThread('t-b')))
            assert.strictEqual(adopted.thread, null)

            // A stopped name is free again: the next thread to start it owns it.
            yield* kernel.invoke(processesStop, { name: 'qa-dev' })
            const reused = yield* start('qa-dev', nodeCommand(file)).pipe(withInvocation(fromThread('t-b')))
            assert.strictEqual(reused.thread, 't-b')
          }),
          shutdown(kernel),
        )
      }),
    30_000,
  )
})
