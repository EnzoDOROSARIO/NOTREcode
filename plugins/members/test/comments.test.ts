import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { commentsPlugin } from '@notrecode/comments'
import { commentsAdd, commentsList, commentsResolve } from '@notrecode/comments/contracts'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { Effect } from 'effect'
import { threadsAccess, threadsShare } from '../src/contracts.ts'
import { makeMembersPlugin } from '../src/plugin.ts'
import { createThread, database, root, send } from './harness.ts'

const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })

/** Two invitations' browsers on one thread (D17): a commenter, and a viewer who only reads. */
const commenter = as('guest:inv_c:1')
const viewer = as('guest:inv_v:1')

const setUp = Effect.gen(function* () {
  const kernel = yield* makeKernelWithBus([threadsPlugin, commentsPlugin(), makeMembersPlugin({ owners: ['root'] })])
  const thread = yield* createThread(kernel, root, 'Review')
  const message = yield* send(kernel, thread.id, root, 'Use a queue for the retries')
  yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'guest:inv_c:*', rights: ['read', 'comment'] }).pipe(withInvocation(root))
  yield* kernel.invoke(threadsShare, { thread: thread.id, with: 'guest:inv_v:*', rights: ['read'] }).pipe(withInvocation(root))

  return { kernel, thread: thread.id, message: message.id }
})

describe('the comment right (multiplayer M7, D5)', () => {
  it.effect('a commenter comments and resolves; a viewer reads the comments and is refused both', () =>
    Effect.gen(function* () {
      const { kernel, thread, message } = yield* setUp
      assert.include((yield* kernel.invoke(threadsAccess, { thread }).pipe(withInvocation(commenter))).rights, 'comment')
      assert.notInclude((yield* kernel.invoke(threadsAccess, { thread }).pipe(withInvocation(viewer))).rights, 'comment')

      const comment = yield* kernel.invoke(commentsAdd, { thread, message, text: 'why not a lock?' }).pipe(withInvocation(commenter))
      yield* kernel.invoke(commentsResolve, { thread, comment: comment.id, resolved: true }).pipe(withInvocation(commenter))

      const read = yield* kernel.invoke(commentsList, { thread }).pipe(withInvocation(viewer))
      assert.deepStrictEqual(
        read.comments.map(entry => entry.text),
        ['why not a lock?'],
        'a viewer reads them',
      )
      assert.isFalse(read.canComment, 'and the page offers no Comment')
      assert.isTrue((yield* kernel.invoke(commentsList, { thread }).pipe(withInvocation(commenter))).canComment)

      const added = yield* Effect.flip(kernel.invoke(commentsAdd, { thread, message, text: 'me too' }).pipe(withInvocation(viewer)))
      assert.strictEqual(added._tag, 'OperationDenied')
      const resolved = yield* Effect.flip(kernel.invoke(commentsResolve, { thread, comment: comment.id, resolved: false }).pipe(withInvocation(viewer)))
      assert.strictEqual(resolved._tag, 'OperationDenied')
      const stranger = yield* Effect.flip(kernel.invoke(commentsList, { thread }).pipe(withInvocation(as('guest:inv_x:1'))))
      assert.strictEqual(stranger._tag, 'OperationDenied', 'a guest of another invitation reads nothing')
    }).pipe(Effect.provide(database)),
  )
})
