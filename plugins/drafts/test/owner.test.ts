import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'

import { Effect } from 'effect'
import { draftsList } from '../src/contracts.ts'
import { makeDraftsPlugin } from '../src/index.ts'
import { textDiff } from '../src/text-diff.ts'
import { createDraft, database, getDraft } from './harness.ts'

/**
 * A draft an op owns (a space page body today) is not a draft a person listed: the owning operation addresses it by id and
 * keeps its own index, so `drafts.list` stays the list of named drafts and `maxDrafts` bounds what a person can pile up.
 */
describe('owned drafts', () => {
  it.effect('leaves an owned draft out of the list and out of the draft count', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makeDraftsPlugin({ maxDrafts: 1 })])
      const owned = yield* createDraft(kernel, { title: 'Space page', text: 'page body', owner: 'spaces', thread: 'thread-1' })
      assert.strictEqual(owned.draft.owner, 'spaces')

      // One named draft still fits the cap of one: the owned draft above does not count against it.
      const named = yield* createDraft(kernel, { text: 'Named draft' })
      assert.strictEqual(named.draft.owner, null, 'a draft without an owner is a named draft')

      const listed = yield* kernel.invoke(draftsList, {})
      assert.deepStrictEqual(
        listed.drafts.map(draft => draft.id),
        [named.draft.id],
        'drafts.list lists named drafts only',
      )
      const byThread = yield* kernel.invoke(draftsList, { thread: 'thread-1' })
      assert.deepStrictEqual(byThread.drafts, [], 'a thread filter does not surface an owned draft either')

      const overCap = yield* createDraft(kernel, { text: 'Second named draft' }).pipe(Effect.flip)
      assert.strictEqual(overCap._tag, 'DraftLimitReached', 'the cap still bounds the named drafts')
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps the project scope of an owned draft through a read by id', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makeDraftsPlugin()])
      const created = yield* createDraft(kernel, { text: 'A page in a project space', owner: 'spaces', project: 'project-1' })
      assert.strictEqual(created.draft.project, 'project-1')

      const read = yield* getDraft(kernel, created.draft.id)
      assert.strictEqual(read.draft.owner, 'spaces')
      assert.strictEqual(read.draft.project, 'project-1', 'the scope a member guard decides on survives a round trip')

      const unowned = yield* createDraft(kernel, { text: 'A named draft' })
      assert.strictEqual(unowned.draft.project, null)
    }).pipe(Effect.provide(database)),
  )

  it.effect('holds several owned drafts of one thread, so a page tree is not one draft per thread', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([makeDraftsPlugin()])
      const first = yield* createDraft(kernel, { title: 'Index', text: 'first page', owner: 'spaces', thread: 'thread-1' })
      const second = yield* createDraft(kernel, { title: 'Risks', text: 'second page', owner: 'spaces', thread: 'thread-1' })
      assert.notStrictEqual(first.draft.id, second.draft.id, 'the thread and purpose unique index does not reach an owned draft')

      const reopened = yield* getDraft(kernel, second.draft.id)
      assert.strictEqual(reopened.text, 'second page')
    }).pipe(Effect.provide(database)),
  )

  it('turns one edit into the span that changed', () => {
    assert.deepStrictEqual(textDiff('abc', 'aXc'), { index: 1, remove: 1, insert: 'X' })
  })
})
