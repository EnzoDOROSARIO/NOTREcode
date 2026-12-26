import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { AwaitedResult } from '@notrecode/runtime-contracts/awaited-result'
import { MessageWaiting } from '@notrecode/runtime-contracts/message-waiting'
import { Deferred, Effect, Fiber, Queue, Schedule, Schema } from 'effect'
import { fsWrite, shellKill, shellOutput, shellRun } from '../src/contracts.ts'
import { agentIn, alice, workspace } from './harness.ts'

/** The queue of a thread as the shell calls it: by id, with the input `agent.queue.add` takes. */
const queueAdd = defineOperation({
  id: 'agent.queue.add',
  kind: 'mutation',
  description: 'Records what is queued.',
  input: Schema.Struct({ threadId: Schema.String, text: Schema.String, clientId: Schema.String }),
  output: Schema.Struct({}),
})

const detaching = Effect.fn(function* (detachAfterMs: number) {
  const queued = yield* Queue.unbounded<{ readonly threadId: string; readonly text: string; readonly by: Participant }>()
  const loop = definePlugin({
    id: 'queue-recorder',
    version: '1.0.0',
    operations: [queueAdd],
    setup: Effect.succeed([
      contribute(queueAdd).impl({
        name: 'record',
        strength: 'default',
        run: input =>
          Effect.gen(function* () {
            const { participant } = yield* CurrentInvocation
            yield* Queue.offer(queued, { threadId: input.threadId, text: input.text, by: participant })

            return {}
          }),
      }),
    ]),
  })

  return { ...(yield* workspace({ tools: { shell: { detachAfterMs } }, plugins: [loop] })), queued }
})

/** Runs until the test writes `go`, so its end is a signal and not a duration. */
const untilTold = 'until [ -e go ]; do /bin/sleep 0.05; done; echo merged'

/** Each case starts real shells, which take seconds on a loaded machine. */
const spawning = 20_000

describe("a long command of an agent's turn", () => {
  it.live(
    'goes on as a background job, and its end is posted once to the thread that started it',
    () =>
      Effect.gen(function* () {
        const { kernel, queued, root } = yield* detaching(50)
        const moved = yield* kernel.invoke(shellRun, { command: untilTold }).pipe(withInvocation(agentIn('t1', root)))
        if (moved._tag !== 'Backgrounded') return assert.fail(`the command was expected to be moved, and it answered ${moved._tag}`)
        assert.strictEqual(moved.status, 'running')

        yield* kernel.invoke(fsWrite, { path: 'go', content: '' })
        const told = yield* Queue.take(queued)
        assert.strictEqual(told.threadId, 't1')
        assert.include(told.text, `Background job ${moved.jobId} ended with exit code 0`)
        assert.strictEqual(told.by.kind, 'automation', 'the message is not the words of a person')
        const read = yield* kernel.invoke(shellOutput, { jobId: moved.jobId }).pipe(withInvocation(agentIn('t1', root)))
        assert.deepInclude(read, { status: 'exited', exitCode: 0, stdout: 'merged\n' })
        assert.strictEqual(yield* Queue.size(queued), 0)
      }),
    spawning,
  )

  it.live(
    'is not announced to an agent that waited for its end or stopped it, and is when a person stopped it',
    () =>
      Effect.gen(function* () {
        const { kernel, queued, root } = yield* detaching(50)
        const start = (command: string) =>
          kernel.invoke(shellRun, { command, background: true }).pipe(
            withInvocation(agentIn('t1', root)),
            Effect.map(result => (result._tag === 'Completed' ? '' : result.jobId)),
          )
        const waited = yield* start(untilTold)
        const waiting = yield* kernel.invoke(shellOutput, { jobId: waited, wait: true }).pipe(withInvocation(agentIn('t1', root)), Effect.forkChild)
        yield* Effect.yieldNow
        yield* kernel.invoke(fsWrite, { path: 'go', content: '' })
        assert.strictEqual((yield* Fiber.join(waiting)).status, 'exited')
        const stopped = yield* start('/bin/sleep 30')
        yield* kernel.invoke(shellKill, { jobId: stopped }).pipe(withInvocation(agentIn('t1', root)))
        const byPerson = yield* start('/bin/sleep 30')
        yield* kernel.invoke(shellKill, { jobId: byPerson }).pipe(withInvocation(alice))

        // The person's stop is the last thing told, so everything before it has been said by then.
        const told: Array<string> = []
        while (!told.some(text => text.includes(`${byPerson} was stopped by a person`))) told.push((yield* Queue.take(queued)).text)
        assert.isFalse(
          told.some(text => text.includes(`${waited} `) || text.includes(`${stopped} `)),
          told.join('\n'),
        )
      }),
    spawning,
  )

  it.live(
    'stays in the foreground for a person, for a program that reads its result, with `onTimeout: "kill"`, and with the setting at 0',
    () =>
      Effect.gen(function* () {
        const { kernel, root } = yield* detaching(50)
        const never = yield* detaching(0)
        const command = '/bin/sleep 0.3; echo done'
        const results = yield* Effect.all(
          [
            kernel.invoke(shellRun, { command }).pipe(withInvocation(alice)),
            kernel.invoke(shellRun, { command }).pipe(withInvocation(agentIn('t1', root)), Effect.provideService(AwaitedResult, true)),
            kernel.invoke(shellRun, { command, onTimeout: 'kill' }).pipe(withInvocation(agentIn('t1', root))),
            never.kernel.invoke(shellRun, { command }).pipe(withInvocation(agentIn('t1', never.root))),
          ],
          { concurrency: 'unbounded' },
        )
        for (const result of results) assert.deepInclude(result, { _tag: 'Completed', exitCode: 0, stdout: 'done\n' })
      }),
    spawning,
  )

  it.live(
    "makes way for a person's message long before its wait ends, and goes on",
    () =>
      Effect.gen(function* () {
        const { kernel, queued, root } = yield* detaching(600_000)
        const message = yield* Deferred.make<void>()
        const run = (input: { readonly command: string; readonly timeoutMs?: number }) =>
          kernel.invoke(shellRun, input).pipe(withInvocation(agentIn('t1', root)), Effect.provideService(MessageWaiting, Deferred.await(message)))
        yield* Deferred.succeed(message, undefined)
        const [quick, moved, limited] = yield* Effect.all(
          // One that ends at once is not worth a job, and one that named its own timeout makes way too.
          [run({ command: 'echo quick' }), run({ command: untilTold }), run({ command: untilTold, timeoutMs: 15_000 })],
          { concurrency: 'unbounded' },
        )
        assert.deepInclude(quick, { _tag: 'Completed', stdout: 'quick\n' })
        assert.deepInclude(moved, { _tag: 'Backgrounded', status: 'running' })
        assert.deepInclude(limited, { _tag: 'Backgrounded', status: 'running' })

        yield* kernel.invoke(fsWrite, { path: 'go', content: '' })
        const told = [(yield* Queue.take(queued)).text, (yield* Queue.take(queued)).text]
        assert.isTrue(
          told.every(text => text.includes('ended with exit code 0')),
          told.join('\n'),
        )
      }),
    spawning,
  )

  it.live(
    'dies with a turn that is stopped before it was moved',
    () =>
      Effect.gen(function* () {
        const { kernel, fs, path, root } = yield* detaching(60_000)
        const turn = yield* kernel
          .invoke(shellRun, { command: 'echo $$ > shell.pid.part; /bin/mv shell.pid.part shell.pid; while :; do /bin/sleep 0.05; done' })
          .pipe(withInvocation(agentIn('t1', root)), Effect.forkChild)
        // The file is the shell's ready signal: a bounded read loop, as no operation reports the first output.
        const pid = yield* fs.readFileString(path.join(root, 'shell.pid')).pipe(Effect.retry({ schedule: Schedule.spaced('20 millis') }))
        yield* Fiber.interrupt(turn)
        const alive = yield* kernel.invoke(shellRun, { command: `kill -0 ${pid.trim()} 2>/dev/null && echo alive || echo gone` })
        assert.deepInclude(alive, { stdout: 'gone\n' })
      }),
    spawning,
  )
})
