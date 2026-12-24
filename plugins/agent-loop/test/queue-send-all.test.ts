import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, type Scope } from 'effect'
import { agentRun, agentSteer } from '../src/index.ts'
import { agentQueueAdd, agentQueueList, agentQueueRemove, agentQueueSendAll } from '../src/queue-contracts.ts'
import { fixtureTools, scratch, session } from './harness.ts'

/**
 * The whole queue sent at once (owner 2026-12-23: "a way to send the whole queue at once?") and an edited message going
 * back where it stood (same day: "should use the position where it was before the edits").
 */

const picture = { _tag: 'AttachmentRef' as const, uri: 'fixture://queue-test/shot.png', mediaType: 'image/png', name: 'shot.png', size: 70 }

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

/** A running turn that takes no message until it ends, as a CLI runtime's does: a steer goes back to the queue. */
const readsNothing = definePlugin({
  id: 'fixture-reads-nothing',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(agentSteer).around({
      name: 'fixture-reads-nothing',
      band: 'policy',
      wrap: () => input => Effect.succeed({ runId: input.runId, delivered: 'queued' as const }),
    }),
  ]),
})

/** A thread whose turn runs until the test ends, and what the tests ask of its queue. */
const busyThread = (options: { readonly readsNothing: boolean }, body: (thread: Busy) => Effect.Effect<void, unknown, Kernel>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
    yield* session(
      {
        home: dirs.home,
        workspace: dirs.workspace,
        agentLoop: { agents: [{ id: 'default', model: 'scripted/default', tools: ['fixture.wait'] }] },
        plugins: [fixtureTools(gates), ...(options.readsNothing ? [readsNothing] : [])],
        turns: [{ toolCalls: [{ name: 'fixture_wait', params: {} }] }, { text: ['read them'] }],
      },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const threadId = (yield* kernel.invoke(threadsCreate, { title: 'send all' })).id
        yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'first' }] })
        const { runId } = yield* kernel.invoke(agentRun, { threadId })
        yield* Deferred.await(gates.reached)
        yield* body({
          threadId,
          runId,
          queued: Effect.map(kernel.invoke(agentQueueList, { threadId }), listed => listed.messages),
          posted: Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 100 }), page =>
            page.messages.filter(message => message.author.kind === 'human').map(message => message.parts),
          ),
        })
        yield* Deferred.succeed(gates.release, undefined)
      }),
    )
  })

interface Busy {
  readonly threadId: string
  readonly runId: string
  readonly queued: Effect.Effect<(typeof agentQueueList.output.Type)['messages'], unknown>
  readonly posted: Effect.Effect<ReadonlyArray<(typeof messagesList.output.Type)['messages'][number]['parts']>, unknown>
}

const text = (words: string) => ({ _tag: 'Text' as const, text: words })

describe('the whole queue sent at once', () => {
  live('sends every message once, in order, pictures included, however often it is asked', () =>
    busyThread({ readsNothing: false }, ({ threadId, runId, queued, posted }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const ids = [
          (yield* kernel.invoke(agentQueueAdd, { threadId, text: 'second' })).queued.id,
          (yield* kernel.invoke(agentQueueAdd, { threadId, text: 'look', attachments: [picture] })).queued.id,
          (yield* kernel.invoke(agentQueueAdd, { threadId, text: 'fourth' })).queued.id,
        ]
        const answers = yield* Effect.all(
          Array.from({ length: 4 }, () => kernel.invoke(agentQueueSendAll, { threadId })),
          { concurrency: 'unbounded' },
        )
        assert.deepStrictEqual(
          answers.flatMap(answer => answer.sent.map(sent => [sent.id, sent.runId])),
          ids.map(id => [id, runId]),
          'four presses send three messages, into the turn that runs',
        )
        assert.isTrue(answers.every(answer => answer.stopped === null))
        assert.deepStrictEqual(yield* posted, [[text('first')], [text('second')], [text('look'), picture], [text('fourth')]])
        assert.deepStrictEqual(yield* queued, [])
      }),
    ),
  )

  live('stops at the first message the turn cannot read: all keep their places, and the answer says why', () =>
    busyThread({ readsNothing: true }, ({ threadId, runId, queued, posted }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const second = (yield* kernel.invoke(agentQueueAdd, { threadId, text: 'second' })).queued.id
        yield* kernel.invoke(agentQueueAdd, { threadId, text: 'third' })
        const answer = yield* kernel.invoke(agentQueueSendAll, { threadId })
        assert.deepStrictEqual([answer.sent, answer.stopped?.id], [[], second])
        assert.match(answer.stopped?.reason ?? '', /only when it ends/)
        assert.deepStrictEqual(
          (yield* queued).map(message => [message.text, message.state, message.heldBy]),
          [
            ['second', 'queued', runId],
            ['third', 'queued', null],
          ],
        )
        assert.deepStrictEqual(yield* posted, [[text('first')]])
      }),
    ),
  )

  live('a message taken out and queued again with its place stands where it stood', () =>
    busyThread({ readsNothing: false }, ({ threadId, queued }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const add = (words: string, place?: number | null) =>
          Effect.map(
            kernel.invoke(agentQueueAdd, { threadId, text: words, ...(place === undefined || place === null ? {} : { place }) }),
            added => added.queued.id,
          )
        const words = Effect.map(queued, messages => messages.map(message => message.text))
        const take = (id: string) => Effect.map(kernel.invoke(agentQueueRemove, { threadId, id }), taken => taken.place)
        const a = yield* add('a')
        const b = yield* add('b')
        const c = yield* add('c')
        const middle = yield* take(b)
        // The one ahead leaves while the words are being edited: an index would now point one too far.
        yield* take(a)
        yield* add('b2', middle)
        assert.deepStrictEqual(yield* words, ['b2', 'c'])
        // The last one: a message queued meanwhile got its number, and still comes after it.
        const last = yield* take(c)
        yield* add('d')
        yield* add('c2', last)
        assert.deepStrictEqual(yield* words, ['b2', 'c2', 'd'])
        yield* add('e')
        assert.deepStrictEqual(yield* words, ['b2', 'c2', 'd', 'e'], 'without a place, last')
        assert.isNull(yield* take(a), 'a message that is gone has none')
      }),
    ),
  )

  live("an edited message goes back where it stood, before a person's later one and the agent mail that waits", () =>
    busyThread({ readsNothing: false }, ({ threadId, queued }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* kernel.invoke(agentQueueAdd, { threadId, text: 'a' })
        const b = yield* kernel.invoke(agentQueueAdd, { threadId, text: 'b' })
        yield* kernel
          .invoke(agentQueueAdd, { threadId, text: 'mail' })
          .pipe(withInvocation({ participant: { id: 'mail:local', kind: 'automation' }, scope: {}, correlationId: 'queued-mail' }))
        const { place } = yield* kernel.invoke(agentQueueRemove, { threadId, id: b.queued.id })
        yield* kernel.invoke(agentQueueAdd, { threadId, text: 'later' })
        yield* kernel.invoke(agentQueueAdd, { threadId, text: 'b2', ...(place === null ? {} : { place }) })
        assert.deepStrictEqual(
          (yield* queued).map(message => message.text),
          ['a', 'b2', 'later', 'mail'],
        )
      }),
    ),
  )
})
