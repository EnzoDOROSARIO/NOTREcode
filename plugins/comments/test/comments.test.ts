import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentContext } from '@notrecode/agent-loop/context'
import { commentsAdd, commentsList, commentsResolve, commentsWatch, type ThreadComments } from '@notrecode/comments/contracts'
import { type InboxEvent, inboxList, inboxWatch } from '@notrecode/inbox/contracts'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Queue, Stream } from 'effect'
import { scratch, session } from './harness.ts'

/**
 * Comments end to end on the runtime a release boots (multiplayer M7): discussions anchored on a thread's messages, with
 * replies and Resolve, kept apart from the messages so the agent never reads them.
 */

const as = (id: string) => withInvocation({ participant: { id, kind: 'human' }, scope: {}, correlationId: `test:${id}` })

const text = (value: string) => [{ _tag: 'Text' as const, text: value }]

describe('comments', () => {
  it.live('keeps discussions per message: start, reply, resolve, reopen; never on a message the thread does not hold', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          const first = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Use a queue for the retries') }).pipe(as('sam'))
          const second = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Then cap them at three') }).pipe(as('sam'))

          const opened = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: first.id, text: '  why not a lock?  ' }).pipe(as('lee'))
          assert.deepInclude(opened, { thread: thread.id, parent: null, text: 'why not a lock?', resolvedAt: null })
          assert.deepStrictEqual(opened.anchor, { kind: 'message', id: first.id, excerpt: 'Use a queue for the retries' }, 'the excerpt is the message')
          assert.strictEqual(opened.author.id, 'lee')

          const reply = yield* kernel
            .invoke(commentsAdd, { thread: thread.id, message: first.id, text: 'a lock blocks the loop', replyTo: opened.id })
            .pipe(as('sam'))
          assert.strictEqual(reply.parent, opened.id, 'a reply joins the discussion')
          const nested = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: first.id, text: 'fair', replyTo: reply.id }).pipe(as('lee'))
          assert.strictEqual(nested.parent, opened.id, 'a reply to a reply joins the first comment: one level, as Linear')
          yield* kernel.invoke(commentsAdd, { thread: thread.id, message: second.id, text: 'three is arbitrary' }).pipe(as('lee'))

          const onFirst = yield* kernel.invoke(commentsList, { thread: thread.id, message: first.id })
          assert.deepStrictEqual(
            onFirst.comments.map(comment => comment.text),
            ['why not a lock?', 'a lock blocks the loop', 'fair'],
          )
          assert.lengthOf((yield* kernel.invoke(commentsList, { thread: thread.id })).comments, 4)
          assert.isTrue(onFirst.canComment, 'without the members plugin nobody is refused')

          const resolved = yield* kernel.invoke(commentsResolve, { thread: thread.id, comment: nested.id, resolved: true }).pipe(as('sam'))
          assert.strictEqual(resolved.id, opened.id, 'any comment names its discussion')
          assert.strictEqual(resolved.resolvedBy?.id, 'sam')
          assert.isNumber(resolved.resolvedAt)
          const reopened = yield* kernel.invoke(commentsResolve, { thread: thread.id, comment: opened.id, resolved: false }).pipe(as('lee'))
          assert.deepInclude(reopened, { resolvedAt: null, resolvedBy: null })

          const elsewhere = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, message: 'no-such-message', text: 'x' }))
          assert.strictEqual(elsewhere._tag, 'CommentAnchorUnknown')
          const wrongDiscussion = yield* Effect.flip(kernel.invoke(commentsAdd, { thread: thread.id, message: second.id, text: 'x', replyTo: opened.id }))
          assert.strictEqual(wrongDiscussion._tag, 'CommentNotFound', 'a reply stays on its discussion’s message')
          const missing = yield* Effect.flip(kernel.invoke(commentsResolve, { thread: thread.id, comment: 'nope', resolved: true }))
          assert.strictEqual(missing._tag, 'CommentNotFound')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a comment never reaches the agent: the context of the next model call holds the message, not the comment', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Ship the queue-backed retries') }).pipe(as('sam'))
          yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'PEOPLE-ONLY-REMARK about the deadline' }).pipe(as('lee'))

          const prompt = JSON.stringify(yield* kernel.invoke(agentContext, { threadId: thread.id }))
          assert.include(prompt, 'Ship the queue-backed retries', 'the context reads the thread’s messages')
          assert.notInclude(prompt, 'PEOPLE-ONLY-REMARK', 'and never a comment')
        }),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('a comment mentioning @name gives that person a mentioned row naming the commenter, never the commenter', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          // Bob becomes a participant the mention resolves to by posting in the thread.
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('I will look later') }).pipe(as('bob'))
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Use a queue') }).pipe(as('lee'))
          const rows = yield* Queue.unbounded<InboxEvent>()
          yield* kernel.stream(inboxWatch, {}).pipe(
            Stream.runForEach(event => Queue.offer(rows, event)),
            as('bob'),
            Effect.forkScoped,
          )
          assert.strictEqual((yield* Queue.take(rows))._tag, 'Snapshot')

          yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: '@bob is a lock simpler? @lee' }).pipe(as('lee'))
          const mentioned = yield* Effect.gen(function* () {
            for (;;) {
              const event = yield* Queue.take(rows)
              if (event._tag === 'Upserted' && event.item.kind === 'mentioned') return event.item
            }
          })
          assert.deepInclude(mentioned, { thread: thread.id, needsYou: false, title: 'lee mentioned you in a comment' })
          assert.strictEqual(mentioned.participant.id, 'bob')
          assert.include(mentioned.body, 'is a lock simpler?')
          const own = yield* kernel.invoke(inboxList, { status: 'all' }).pipe(as('lee'))
          assert.isFalse(
            own.items.some(item => item.kind === 'mentioned'),
            'the commenter is never told of their own mention',
          )
        }).pipe(Effect.scoped),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('the watch sends the thread’s comments, then all of them again after each change', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'Review' })
          const message = yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('Plan') }).pipe(as('sam'))
          const other = yield* kernel.invoke(threadsCreate, { title: 'Other' })
          const otherMessage = yield* kernel.invoke(messagesSend, { thread: other.id, parts: text('Elsewhere') }).pipe(as('sam'))

          const seen = yield* Queue.unbounded<ThreadComments>()
          yield* kernel.stream(commentsWatch, { thread: thread.id }).pipe(
            Stream.runForEach(event => Queue.offer(seen, event)),
            Effect.forkScoped,
          )
          assert.lengthOf((yield* Queue.take(seen)).comments, 0, 'first the comments there are')
          yield* kernel.invoke(commentsAdd, { thread: other.id, message: otherMessage.id, text: 'not here' }).pipe(as('lee'))
          const added = yield* kernel.invoke(commentsAdd, { thread: thread.id, message: message.id, text: 'looks good' }).pipe(as('lee'))
          const afterAdd = yield* Queue.take(seen)
          assert.deepStrictEqual(
            afterAdd.comments.map(comment => comment.text),
            ['looks good'],
            'another thread’s comment never reaches this watch',
          )
          yield* kernel.invoke(commentsResolve, { thread: thread.id, comment: added.id, resolved: true }).pipe(as('sam'))
          assert.isNotNull((yield* Queue.take(seen)).comments[0]?.resolvedAt ?? null)
        }).pipe(Effect.scoped),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
