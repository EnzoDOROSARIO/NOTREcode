import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { withInvocation } from '@notrecode/kernel/invocation'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { draftsClaim } from '../src/contracts.ts'
import { draftsPlugin } from '../src/index.ts'
import { alice, bob, clientFrom, database, databaseAt, openComposer, push, removeDraft, withDatabaseFile } from './harness.ts'

/**
 * Multiplayer M9: one send per revision of a thread's shared composer draft. Two people pressing Send on the same text at
 * the same moment, or one person pressing twice, claim the same revision: the first claim wins and every later one is
 * told who sent it, so the page sends nothing.
 */
describe('drafts.claim', () => {
  it.effect('lets the first claim of a revision win and names the winner to every later one', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([draftsPlugin])
      const opened = yield* openComposer(kernel, 'thread-1')
      const editor = clientFrom(opened.state)
      editor.append('ship the fix')
      yield* push(kernel, opened.draft.id, editor)
      editor.close()
      const revision = { draftId: opened.draft.id, seq: 1, text: 'ship the fix' }

      const [first, second] = yield* Effect.all(
        [kernel.invoke(draftsClaim, revision).pipe(withInvocation(alice)), kernel.invoke(draftsClaim, revision).pipe(withInvocation(bob))],
        { concurrency: 2 },
      )
      assert.deepStrictEqual([first.claimed, second.claimed].toSorted(), [false, true], 'exactly one of two concurrent claims of one revision wins')
      const winner = first.claimed ? first : second
      const loser = first.claimed ? second : first
      assert.strictEqual(loser.by, winner.by, 'the refused claim names who sent it')
      assert.strictEqual(loser.at, winner.at)

      // A double press by the winner is refused too: one revision is one message.
      const again = yield* kernel.invoke(draftsClaim, revision).pipe(withInvocation(winner.by === 'bob' ? bob : alice))
      assert.isFalse(again.claimed)
      assert.strictEqual(again.by, winner.by)

      // Another text at the same position (an edit still on its way) is another revision.
      const other = yield* kernel.invoke(draftsClaim, { ...revision, text: 'ship the fix now' }).pipe(withInvocation(alice))
      assert.isTrue(other.claimed)
      assert.strictEqual(other.by, 'alice')
      // So is the next position, after the send cleared the draft and someone typed the same words again.
      assert.isTrue((yield* kernel.invoke(draftsClaim, { ...revision, seq: 3 }).pipe(withInvocation(bob))).claimed)
    }).pipe(Effect.provide(database)),
  )

  it.effect('decides across two processes on one database, and refuses a draft that is gone', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        const firstConnection = yield* Layer.build(databaseAt(filename))
        const secondConnection = yield* Layer.build(databaseAt(filename))
        const firstKernel = yield* Effect.provideContext(makeKernelWithBus([draftsPlugin]), firstConnection)
        const secondKernel = yield* Effect.provideContext(makeKernelWithBus([draftsPlugin]), secondConnection)
        const opened = yield* openComposer(firstKernel, 'thread-1')
        const revision = { draftId: opened.draft.id, seq: 0, text: 'hello' }
        const [first, second] = yield* Effect.all(
          [firstKernel.invoke(draftsClaim, revision).pipe(withInvocation(alice)), secondKernel.invoke(draftsClaim, revision).pipe(withInvocation(bob))],
          { concurrency: 2 },
        )
        assert.strictEqual([first, second].filter(answer => answer.claimed).length, 1, 'one winner whichever process it reached')

        yield* removeDraft(firstKernel, opened.draft.id)
        const refused = yield* firstKernel.invoke(draftsClaim, { ...revision, seq: 1 }).pipe(withInvocation(alice), Effect.flip)
        assert.strictEqual(refused._tag, 'DraftNotFound')
      }),
    ),
  )
})
