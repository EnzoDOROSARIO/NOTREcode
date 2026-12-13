import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsBody } from '@notrecode/runs/contracts'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { human } from '@notrecode/kernel-test/invocation'
import { Deferred, Effect, Ref, Schema } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session, settled } from './harness.ts'

const model = 'scripted/default'
const person = human('local', { correlationId: 'join-test' })
const ThreadInput = Schema.Struct({ input: Schema.Struct({ threadId: Schema.String }) })
const decodeThread = Schema.decodeUnknownOption(ThreadInput)

describe('agent.run and a turn whose journal ended', () => {
  it.live(
    'a message and agent.run after the turn body returned (run not settled yet) start a new turn instead of joining the ended one',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const late = yield* Deferred.make<typeof agentRun.output.Type>()
        const fired = yield* Ref.make(false)
        // Runs after the first turn's body returned (TurnFinished journaled) and before the runs plugin settles the run.
        const lateMessage = definePlugin({
          id: 'fixture-late',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(runsBody).around({
              name: 'late-message',
              wrap: next => input =>
                Effect.tap(next(input), () =>
                  Effect.gen(function* () {
                    if (yield* Ref.getAndSet(fired, true)) return
                    const thread = decodeThread(input)
                    if (thread._tag === 'None') return
                    const kernel = yield* Kernel
                    const threadId = thread.value.input.threadId
                    yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'one more thing' }] }).pipe(withInvocation(person))
                    yield* Deferred.succeed(late, yield* kernel.invoke(agentRun, { threadId }).pipe(withInvocation(person)))
                  }).pipe(Effect.orDie),
                ),
            }),
          ]),
        })
        const outcome = yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: model },
            plugins: [lateMessage],
            turns: [() => ({ text: ['first answer'] }), () => ({ text: ['second answer'] })],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'hello' }] })
            const first = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            const second = yield* Deferred.await(late)
            yield* settled(second.runId)
            const texts = (yield* kernel.invoke(messagesList, { thread: thread.id, limit: 50 })).messages.flatMap(message =>
              message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])),
            )

            return { first, second, texts }
          }),
        )
        assert.strictEqual(outcome.first.state, 'completed')
        assert.isTrue(outcome.second.started, 'a new turn started')
        assert.notStrictEqual(outcome.second.runId, outcome.first.runId, 'the ended turn was not joined')
        assert.deepStrictEqual(outcome.texts, ['hello', 'first answer', 'one more thing', 'second answer'])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile (SQLite files, every built-in) and runs two turns.
    10_000,
  )
})
