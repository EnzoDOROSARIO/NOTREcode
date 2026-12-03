import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { runsWatch } from '@maocode/runs'
import { type Message, messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Deferred, Effect, Fiber, type Scope, Stream } from 'effect'
import { agentRun } from '../src/index.ts'
import { agentQueueAdd, agentQueueList, agentQueueMove, agentQueueRemove, agentQueueSend } from '../src/queue-contracts.ts'
import { fixtureTools, scratch, session } from './harness.ts'

/**
 * The thread message queue: a message queued while a turn runs waits unposted and becomes the next turn once that one
 * completes; Remove takes one out, Move reorders what runs first, Send now steers with it, and a thread with no turn
 * running sends at once.
 */

const model = 'scripted/default'

const texts = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [`${message.author.kind}:${part.text}`] : [])))

const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => texts(page.messages)))

/** The next turn that completes other than `runId`, watched before it can start. */
const nextCompleted = (runId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* Effect.forkChild(
      kernel.stream(runsWatch, { fromNow: true }).pipe(
        Stream.filter(entry => entry.runId !== runId && entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
        Stream.runHead,
      ),
      { startImmediately: true },
    )
  })

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

describe('the message queue', () => {
  live('holds a message while the turn runs, sends it as the next turn once that one completes, and drops a removed one', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.wait'] }] },
          plugins: [fixtureTools(gates)],
          turns: [{ toolCalls: [{ name: 'fixture_wait', params: {} }] }, { text: ['first done'] }, { text: ['second done'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'queue' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'first' }] })
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id })
          yield* Deferred.await(gates.reached)

          const third = yield* kernel.invoke(agentQueueAdd, { threadId: thread.id, text: 'third' })
          const second = yield* kernel.invoke(agentQueueAdd, { threadId: thread.id, text: 'second' })
          assert.isNull(second.sent, 'a running turn queues the message')
          const listed = () => Effect.map(kernel.invoke(agentQueueList, { threadId: thread.id }), found => found.messages.map(message => message.text))
          assert.deepStrictEqual(yield* listed(), ['third', 'second'])
          // Move puts `second` first; an index past the end means last; a message that is gone moves nothing.
          const moved = yield* kernel.invoke(agentQueueMove, { threadId: thread.id, id: second.queued?.id ?? '', index: 0 })
          assert.deepStrictEqual([moved.moved, moved.messages.map(message => message.text)], [true, ['second', 'third']])
          assert.deepStrictEqual(yield* listed(), ['second', 'third'], 'the order is stored, not only answered')
          assert.isFalse((yield* kernel.invoke(agentQueueMove, { threadId: thread.id, id: 'gone', index: 0 })).moved)
          assert.notInclude(yield* messagesOf(thread.id), 'human:second', 'a queued message is not posted: the running turn never reads it')
          // Remove answers the message it took out (an edit puts its text back in the composer), then nothing.
          assert.strictEqual((yield* kernel.invoke(agentQueueRemove, { threadId: thread.id, id: third.queued?.id ?? '' })).removed?.text, 'third')
          assert.deepStrictEqual(yield* kernel.invoke(agentQueueRemove, { threadId: thread.id, id: third.queued?.id ?? '' }), { removed: null })

          const next = yield* nextCompleted(run.runId)
          yield* Deferred.succeed(gates.release, undefined)
          yield* Fiber.join(next)
          assert.deepStrictEqual(yield* messagesOf(thread.id), ['human:first', 'agent:first done', 'human:second', 'agent:second done'])
          assert.deepStrictEqual((yield* kernel.invoke(agentQueueList, { threadId: thread.id })).messages, [], 'sent once, then gone')
          assert.deepStrictEqual(yield* kernel.invoke(agentQueueSend, { threadId: thread.id, id: second.queued?.id ?? '' }), { sent: null }, 'never twice')
        }),
      )
    }),
  )

  live('sends at once on a thread with no turn running', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, agentLoop: { defaultModel: model }, turns: [{ text: ['hello back'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'idle' })
          const done = yield* nextCompleted('')
          const added = yield* kernel.invoke(agentQueueAdd, { threadId: thread.id, text: 'hello' })
          assert.isNull(added.queued)
          assert.isNotNull(added.sent)
          yield* Fiber.join(done)
          assert.deepStrictEqual(yield* messagesOf(thread.id), ['human:hello', 'agent:hello back'])
        }),
      )
    }),
  )
})
