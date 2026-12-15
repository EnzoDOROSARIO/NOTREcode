import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { Interrupts, interruptPartKind, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, Stream } from 'effect'
import { agentEvents, agentInterrupt, agentRun, isAgentProgress } from '../src/index.ts'
import { modelHold, scratch, session, settled } from './harness.ts'

describe('who stopped a turn', () => {
  it.live(
    'a stopped turn publishes Interrupted with who stopped it and leaves that notice in the thread',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const reached = yield* Deferred.make<void>()
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: 'scripted/default' },
            plugins: [modelHold({ holdOnCall: 1, reached })],
            turns: [{ text: ['partial answer'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'long task' }] })
            const interrupted = yield* kernel.stream(agentEvents, { threadId: thread.id }).pipe(
              Stream.filter(isAgentProgress),
              Stream.map(delivery => delivery.event),
              Stream.filter(event => event._tag === 'Interrupted'),
              Stream.runHead,
              Effect.forkChild,
            )
            const run = yield* kernel.invoke(agentRun, { threadId: thread.id })
            yield* Deferred.await(reached)
            yield* kernel.invoke(agentInterrupt, { runId: run.runId, reason: 'wrong branch' }).pipe(withInvocation(human('alice')))
            assert.strictEqual((yield* settled(run.runId)).state, 'cancelled')

            const event = yield* Fiber.join(interrupted)
            assert.deepStrictEqual(
              event._tag === 'Some' && event.value._tag === 'Interrupted'
                ? { runId: event.value.runId, state: event.value.state, by: event.value.by, reason: event.value.reason }
                : undefined,
              { runId: run.runId, state: 'cancelled', by: { id: 'alice', as: 'person' }, reason: 'wrong branch' },
            )
            const messages = (yield* kernel.invoke(messagesList, { thread: thread.id, limit: 500 })).messages
            const notices = messages.flatMap(message =>
              message.parts.flatMap(part => (part._tag === 'Extension' && part.kind === interruptPartKind ? [part.data] : [])),
            )
            assert.strictEqual(notices.length, 1)
            const notice = Interrupts.decode(notices[0])
            assert.strictEqual(notice === undefined ? '' : Interrupts.describe(notice), 'Stopped by alice: wrong branch')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.effect('the notice names a person, an agent, the budget guard, a timeout or a parent run', () =>
    Effect.sync(() => {
      const notice = (state: 'cancelled' | 'paused', id: string, as: string, reason: string | null = null) =>
        Interrupts.describe({ runId: 'r', state, by: { id, as }, reason })
      assert.deepStrictEqual(
        [
          notice('cancelled', 'alice', 'person', 'wrong branch'),
          notice('cancelled', 'agent:reviewer', 'agent'),
          notice('paused', 'budgets/daily-usd', 'service', 'paused'),
          notice('cancelled', 'runs:timer', 'timeout', 'timed out: the run exceeded its 60000 ms timeout; start it again'),
          notice('cancelled', 'runs:child', 'parent', 'parent run-1 was cancelled'),
        ],
        ['Stopped by alice: wrong branch', 'Stopped by agent reviewer', 'Paused by budget daily-usd', 'Stopped: timed out', 'Stopped with its parent run'],
      )
    }),
  )
})
