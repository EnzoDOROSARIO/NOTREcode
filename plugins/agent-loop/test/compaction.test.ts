import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import type { ModelRequest } from '@maocode/models/contracts'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Deferred, Effect, type Scope } from 'effect'
import { agentContext, agentRun, contextCompact } from '../src/index.ts'
import { fixtureTools, scratch, session } from './harness.ts'

const model = 'scripted/default'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)))

const say = (threadId: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] }))

// 1000-token window, compaction above 500 estimated tokens (about 2000 characters), the last user turn kept verbatim.
const compaction = { contextWindow: 1_000, threshold: 0.5, keepRecentTurns: 1, pruneMinChars: 200 }

describe('context compaction', () => {
  live('summarizes older turns through a model call and keeps the recent turn verbatim', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const summaryRequests: Array<ModelRequest> = []
      const answered: Array<ModelRequest> = []
      const first = `FIRST-TURN ${'a'.repeat(2_400)}`
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: [] }], compaction },
          turns: [
            { text: ['answer one'] },
            request => {
              summaryRequests.push(request)
              return { text: ['SUMMARY-ONE'] }
            },
            request => {
              answered.push(request)
              return { text: ['answer two'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'long' })
          yield* say(thread.id, first)
          assert.strictEqual(
            (yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state,
            'completed',
            'one turn cannot be compacted: nothing older to summarize',
          )
          yield* say(thread.id, 'second question')
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')

          const transcript = summaryRequests[0]?.messages[0]
          assert.include(transcript?.role === 'user' ? transcript.content : '', 'FIRST-TURN')
          assert.include(transcript?.role === 'user' ? transcript.content : '', 'Assistant: answer one')
          assert.deepStrictEqual(answered[0]?.messages, [
            { role: 'user', content: 'Summary of the earlier conversation (older messages were compacted):\n\nSUMMARY-ONE\n\nsecond question' },
          ])

          const context = yield* kernel.invoke(agentContext, { threadId: thread.id })
          assert.deepStrictEqual(context.messages.at(-1), { role: 'assistant', content: [{ _tag: 'Text', text: 'answer two' }] })
          assert.isBelow(context.estimatedTokens, 500)

          const stored = yield* kernel.invoke(messagesList, { thread: thread.id })
          assert.strictEqual(
            stored.messages[0]?.parts[0]?._tag === 'Text' ? stored.messages[0].parts[0].text : '',
            first,
            'the thread itself is never rewritten',
          )

          const again = yield* kernel.invoke(contextCompact, { threadId: thread.id })
          assert.deepInclude(again, { compacted: false, markerSeq: null }, 'below the threshold nothing happens without force')
        }),
      )
    }),
  )

  live('prunes large old tool results first and skips the summary when that is enough', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
      const answered: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.big'] }], compaction },
          plugins: [fixtureTools(gates)],
          turns: [
            { toolCalls: [{ id: 'big-1', name: 'fixture_big', params: { size: 3_000 } }] },
            { text: ['got it'] },
            request => {
              answered.push(request)
              return { text: ['next done'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'tools' })
          yield* say(thread.id, 'fetch the big thing')
          yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          yield* say(thread.id, 'next')
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')

          const messages = answered[0]?.messages ?? []
          assert.deepStrictEqual(
            messages.map(message => message.role),
            ['user', 'assistant', 'tool', 'assistant', 'user'],
          )
          assert.deepStrictEqual(messages[0], { role: 'user', content: 'fetch the big thing' }, 'no summary: older turns stay verbatim')
          const result = messages[2]?.role === 'tool' ? messages[2].content[0] : undefined
          assert.deepInclude(result, { id: 'big-1', result: { pruned: 'Output removed to save context; call the tool again if you need it.' } })
        }),
      )
    }),
  )

  live('keeps a five-kilobyte old tool result: the default pruning floor is 8 KB, so it is summarized, never pruned', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
      const summaryRequests: Array<ModelRequest> = []
      const answered: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          // No `pruneMinChars`: the defaults decide, and a 2 KB floor would prune the 5 000-character result instead.
          agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.big'] }], compaction: { contextWindow: 1_000, threshold: 0.5, keepRecentTurns: 1 } },
          plugins: [fixtureTools(gates)],
          turns: [
            { toolCalls: [{ id: 'big-1', name: 'fixture_big', params: { size: 5_000 } }] },
            { text: ['got it'] },
            request => {
              summaryRequests.push(request)
              return { text: ['SUMMARY-KEEP'] }
            },
            request => {
              answered.push(request)
              return { text: ['next done'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'floor' })
          yield* say(thread.id, 'fetch the big thing')
          yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          yield* say(thread.id, 'next')
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })).state, 'completed')

          assert.strictEqual(summaryRequests.length, 1, 'pruning alone was not enough, so the older turn was summarized')
          const transcript = summaryRequests[0]?.messages[0]
          const text = transcript?.role === 'user' ? transcript.content : ''
          assert.include(text, 'x'.repeat(1_000), 'the tool result reached the summarizer instead of being replaced by the pruned marker')
          assert.notInclude(text, 'Output removed to save context; call the tool again if you need it.')
          assert.isAtLeast(text.length, 4_000)
          assert.deepStrictEqual(answered[0]?.messages, [
            { role: 'user', content: 'Summary of the earlier conversation (older messages were compacted):\n\nSUMMARY-KEEP\n\nnext' },
          ])
        }),
      )
    }),
  )
})
