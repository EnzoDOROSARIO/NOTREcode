import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs'
import type { ModelRequest } from '@notrecode/models/contracts'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { Conversation } from '../src/history.ts'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 20_000)

const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

describe('model failures keep context and recover', () => {
  live('text streamed before a non-interrupt failure is kept in the thread marked interrupted', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: [] }] },
          turns: [{ text: ['partial before failing '], failAfterParts: 'auth' }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'partial failure' })
          yield* say(thread.id, 'answer me')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'failed')
          const messages = (yield* kernel.invoke(messagesList, { thread: thread.id })).messages
          const partial = messages.find(message => message.parts.some(part => part._tag === 'Text' && part.text === 'partial before failing '))
          assert.isDefined(partial, 'the streamed text is stored even though the call failed')
          assert.strictEqual(Conversation.stepOf(partial)?.interrupted, true, 'the stored step is marked interrupted')
          assert.include((yield* kernel.invoke(runsGet, { runId: run.runId })).reason ?? '', 'rejected the credentials')
        }),
      )
    }),
  )

  live('a context-length rejection compacts once and retries the model step', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const summaryRequests: Array<ModelRequest> = []
      const answered: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: {
            agents: [{ id: 'default', model, tools: [] }],
            compaction: { contextWindow: 1_000_000, threshold: 0.9, keepRecentTurns: 1, pruneMinChars: 100_000 },
          },
          turns: [
            { fail: 'context-length' },
            request => {
              summaryRequests.push(request)
              return { text: ['SUMMARY'] }
            },
            request => {
              answered.push(request)
              return { text: ['final answer'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'too long' })
          yield* say(thread.id, 'first question')
          yield* kernel
            .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'old answer' }] })
            .pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: { thread: thread.id }, correlationId: 'seed-answer' }))
          yield* say(thread.id, 'second question')

          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.lengthOf(summaryRequests, 1, 'the context-length error triggered one compaction')
          const summarized = summaryRequests[0]?.messages[0]
          assert.include(summarized?.role === 'user' ? summarized.content : '', 'first question')
          assert.lengthOf(answered, 1, 'the step was retried once')
          const messages = (yield* kernel.invoke(messagesList, { thread: thread.id })).messages
          assert.isTrue(messages.some(message => message.parts.some(part => part._tag === 'Text' && part.text === 'final answer')))
        }),
      )
    }),
  )
})
