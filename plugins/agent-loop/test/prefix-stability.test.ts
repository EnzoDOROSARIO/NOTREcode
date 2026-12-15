import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human as asHuman } from '@notrecode/kernel-test/invocation'
import type { ModelRequest } from '@notrecode/models/contracts'
import { type Message, messagesList, messagesSend, threadsCreate, threadsLink } from '@notrecode/threads/contracts'
import { Deferred, Effect, type Scope } from 'effect'
import { Conversation } from '../src/history.ts'
import { agentRun } from '../src/index.ts'
import { fixtureTools, scratch, session } from './harness.ts'

const model = 'scripted/default'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

/** What a provider cache keys on, as bytes: the tool definitions, the system message, then the first `through` messages. */
const prefixBytes = (request: ModelRequest, through: number) =>
  JSON.stringify({ tools: request.tools, system: request.system ?? '', messages: request.messages.slice(0, through) })

const text = (value: string) => [{ _tag: 'Text' as const, text: value }]

const say = (thread: string, value: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: text(value) }))

const run = (thread: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(agentRun, { threadId: thread, wait: true }))

const hasToolResult = (messages: ReadonlyArray<Message>) => messages.some(message => message.parts.some(part => part._tag === 'ToolResult'))

const isSummarizer = (request: ModelRequest) =>
  request.messages.some(message => message.role === 'user' && message.content.includes('Summarize this conversation'))

describe('prompt prefix byte stability', () => {
  live(
    'two consecutive turns keep tools, system and older messages byte-identical',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('a.txt', 'alpha\n')
        // Scripted steps are plain functions of the request, so what they see is recorded as they run.
        const requests: Array<ModelRequest> = []
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: model, agents: [{ id: 'default', tools: ['fs.read'] }] },
            turns: [
              request => {
                requests.push(request)
                return { toolCalls: [{ id: 'read-1', name: 'fs_read', params: { path: 'a.txt' } }] }
              },
              request => {
                requests.push(request)
                return { text: ['read it'] }
              },
              request => {
                requests.push(request)
                return { text: ['second turn done'] }
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'stability' })
            yield* say(thread.id, 'read a.txt')
            assert.strictEqual((yield* run(thread.id)).state, 'completed')
            yield* say(thread.id, 'and now?')
            assert.strictEqual((yield* run(thread.id)).state, 'completed')

            assert.lengthOf(requests, 3, 'turn one made two steps, turn two one')
            const first = requests[0]
            assert.isDefined(first)
            const through = first.messages.length
            for (const [index, request] of requests.entries())
              assert.strictEqual(prefixBytes(request, through), prefixBytes(first, through), `request ${index} moves the cached prefix`)
            const followUp = requests[1]
            const nextTurn = requests[2]
            assert.isDefined(followUp)
            assert.isDefined(nextTurn)
            assert.isAbove(followUp.messages.length, through)
            assert.strictEqual(prefixBytes(nextTurn, followUp.messages.length), prefixBytes(followUp, followUp.messages.length))
            for (const request of requests) assert.strictEqual(request.cache?.key, thread.id, 'the cache key stays the thread id')
          }),
        )
      }),
    // Boots the local runtime profile on a temp home (SQLite, every built-in) and runs two turns.
    20_000,
  )

  live(
    'a compaction costs exactly one miss: the prefix changes on the compacted step, then never again',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('a.txt', 'alpha\n')
        const requests: Array<ModelRequest> = []
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            plugins: [fixtureTools({ reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() })],
            agentLoop: {
              defaultModel: model,
              agents: [{ id: 'default', tools: ['fixture.big', 'fs.read'] }],
              // 4 000-token window, compaction above half of it; the 20 000-character result is what pushes turn two over.
              compaction: { contextWindow: 4_000, threshold: 0.5, keepRecentTurns: 1, pruneMinChars: 200 },
            },
            turns: [
              () => ({ toolCalls: [{ id: 'big-1', name: 'fixture_big', params: { size: 20_000 } }] }),
              request => {
                requests.push(request)
                return { text: ['answer one'] }
              },
              // The compaction's own summary call comes before the step that reads its marker.
              request => {
                assert.isTrue(isSummarizer(request))
                assert.include(JSON.stringify(request.messages), 'x'.repeat(3_000), 'the summarizer sees the live result before transcript clipping')
                return { text: ['SUMMARY-ONE'] }
              },
              request => {
                requests.push(request)
                return { toolCalls: [{ id: 'read-after', name: 'fs_read', params: { path: 'a.txt' } }] }
              },
              request => {
                requests.push(request)
                return { text: ['answer two'] }
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'compaction cost' })
            yield* say(thread.id, 'fetch the big thing')
            assert.strictEqual((yield* run(thread.id)).state, 'completed')
            yield* say(thread.id, 'and now?')
            assert.strictEqual((yield* run(thread.id)).state, 'completed')

            const stored = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 500 })
            const markers = stored.messages.flatMap(message => {
              const marker = Conversation.markerOf(message)
              return marker === undefined ? [] : [marker]
            })
            assert.lengthOf(markers, 1, 'the second turn compacted once')
            assert.isTrue(hasToolResult(stored.messages), 'the thread itself keeps the tool result')
            assert.lengthOf(requests, 3, 'one prompt before compaction and two after it')
            const [before, after, continued] = requests
            assert.isDefined(before)
            assert.isDefined(after)
            assert.isDefined(continued)
            assert.strictEqual(prefixBytes(continued, after.messages.length), prefixBytes(after, after.messages.length))
            // One miss: the compacted step sends a rewritten history, and the system prompt and tools do not move at all.
            assert.strictEqual(after?.system, before?.system, 'the system prompt is not part of what compaction rewrites')
            assert.deepStrictEqual(after?.tools, before?.tools)
            const historyOf = (request: ModelRequest | undefined) => (request?.messages ?? []).map(message => message.role)
            assert.deepStrictEqual(historyOf(before), ['user', 'assistant', 'tool'])
            assert.deepStrictEqual(historyOf(after), ['user'], 'the summary replaces the older turns')
            const rewritten = after?.messages[0]?.role === 'user' ? after.messages[0].content : ''
            assert.include(rewritten, 'SUMMARY-ONE')
            assert.include(rewritten, 'and now?')
          }),
        )
      }),
    // Boots the local runtime profile on a temp home (SQLite, every built-in), runs two turns and one summary call.
    20_000,
  )

  live(
    "a child's lineage turn keeps its place, so a second user message does not move the prompt prefix",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const requests: Array<ModelRequest> = []
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: model, agents: [{ id: 'default', tools: [] }] },
            turns: [
              request => {
                requests.push(request)
                return { text: ['first child answer'] }
              },
              request => {
                requests.push(request)
                return { text: ['second child answer'] }
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const human = (thread: string) => withInvocation(asHuman('local', { scope: { thread }, correlationId: `lineage-${thread}` }))
            const parent = yield* kernel.invoke(threadsCreate, { title: 'parent task' })
            const child = yield* kernel.invoke(threadsCreate, { title: 'child task' }).pipe(human(parent.id))
            yield* kernel.invoke(threadsLink, { threadId: child.id, parentId: parent.id, kind: 'delegation' }).pipe(human(parent.id))
            yield* say(child.id, 'first task')
            assert.strictEqual((yield* run(child.id)).state, 'completed')
            yield* say(child.id, 'second task')
            assert.strictEqual((yield* run(child.id)).state, 'completed')

            assert.lengthOf(requests, 2, 'each child turn made one step')
            const [first, second] = requests
            assert.isDefined(first)
            assert.isDefined(second)
            const lineageAt = (request: ModelRequest) =>
              request.messages.findIndex(message => message.role === 'user' && message.content.includes('<thread-lineage>'))
            const firstAt = lineageAt(first)
            const secondAt = lineageAt(second)
            assert.isAtLeast(firstAt, 0, 'a child carries its lineage')
            assert.strictEqual(secondAt, firstAt, 'the lineage turn keeps the index it had on the previous turn')
            // The cache is what a provider keeps: everything above the lineage turn, compared as bytes.
            assert.strictEqual(prefixBytes(second, secondAt + 1), prefixBytes(first, firstAt + 1), 'the prefix up to the lineage turn is byte-identical')
            assert.isBelow(
              firstAt,
              first.messages.findIndex(message => message.role === 'user' && message.content === 'first task'),
              'the lineage rides above the thread',
            )
            const newest = second.messages.at(-1)
            assert.strictEqual(newest?.role, 'user', 'the new message stays last')
            const newestText = newest?.role === 'user' ? newest.content : ''
            assert.include(newestText, 'second task')
            assert.notInclude(newestText, '<thread-lineage>', 'the lineage never becomes the newest turn')
            // Everything the first turn sent is still the head of the second prompt, unchanged.
            assert.strictEqual(
              prefixBytes(second, first.messages.length),
              prefixBytes(first, first.messages.length),
              'the history the first turn sent is unchanged',
            )
          }),
        )
      }),
    // Boots the local runtime profile on a temp home (SQLite, every built-in) and runs two turns on a linked child thread.
    20_000,
  )
})
