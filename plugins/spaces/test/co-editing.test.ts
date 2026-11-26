import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import {
  appendPage,
  clientFrom,
  createPage,
  createSpace,
  database,
  firstOf,
  historyPage,
  pageDraft,
  patchPage,
  plugins,
  push,
  readPage,
  restorePage,
  writePage,
} from './harness.ts'

/**
 * The core proof: a person's Yjs client and the agent's server-side edits reach one page at the same time, and both sides
 * end on the same text with every edit present. The agent never merges by hand: it reads the draft's state, edits a
 * document and sends the delta, and Yjs decides the order with the person's deltas.
 */
describe('spaces: agent edits merge with a live human client', () => {
  it.effect('a client typing while append and patch run keeps all three edits and both sides converge', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'Plan\n\n## Steps\n\n- one\n' })

      // The person opens the page body as a Yjs document and types, without syncing yet: this edit is in flight.
      const draft = yield* pageDraft(kernel, created.page.draftId)
      const human = clientFrom(draft.state)
      human.insert(0, 'Human: note.\n')
      assert.include(human.text(), 'Human: note.', 'the edit exists only on the client for now')

      // The agent appends and patches from the stored state, which does not hold that in-flight edit.
      const appended = yield* appendPage(kernel, { page: 'launch/plan', text: '- two' })
      assert.include(appended.text, '- two')
      assert.strictEqual(appended.text.includes('Human: note.'), false, 'the agent edits the state it read, not the client’s buffer')
      const patched = yield* patchPage(kernel, { page: 'launch/plan', edits: [{ find: '## Steps', replace: '## Checklist' }] })
      assert.include(patched.text, '## Checklist')

      // The person's deltas reach the store: nothing is lost, nothing needs a merge step.
      yield* push(kernel, created.page.draftId, human)
      const merged = yield* readPage(kernel, { page: 'launch/plan' })
      assert.include(merged.text, 'Human: note.', 'the human edit survives the agent edits')
      assert.include(merged.text, '- two', 'the agent append survives the human edit')
      assert.include(merged.text, '## Checklist', 'the agent patch survives too')
      assert.strictEqual(merged.text.split('Human: note.').length - 1, 1, 'no edit is duplicated by the merge')

      // A client converges by applying the state, which is exactly what a reconnecting editor does.
      const converged = yield* pageDraft(kernel, created.page.draftId)
      human.apply(converged.state)
      assert.strictEqual(human.text(), merged.text, 'the person’s client and the stored page hold one text')
      assert.strictEqual(merged.version, 3, 'one log position per edit committed to the draft')
      human.close()
    }).pipe(Effect.provide(database)),
  )

  it.effect('a restore reaches a live client as a forward edit, so the editor stays in sync', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'v1\n' })

      // A person has the page open while an agent rewrites it twice.
      const draft = yield* pageDraft(kernel, created.page.draftId)
      const live = clientFrom(draft.state)
      yield* writePage(kernel, { page: 'launch/plan', text: 'v2\n', baseVersion: created.version })
      live.apply(yield* Effect.map(pageDraft(kernel, created.page.draftId), next => next.state))
      yield* appendPage(kernel, { page: 'launch/plan', text: '- a step\n' })
      live.apply(yield* Effect.map(pageDraft(kernel, created.page.draftId), next => next.state))
      assert.strictEqual(live.text(), 'v2\n- a step\n')

      // Rewinding applies the old text as a new edit: the live client takes the delta like any other.
      const restored = yield* restorePage(kernel, 'launch/plan', 1)
      assert.strictEqual(restored.text, 'v1\n')
      live.apply(yield* Effect.map(pageDraft(kernel, created.page.draftId), next => next.state))
      assert.strictEqual(live.text(), 'v1\n', 'the open editor shows the restore with no reconnect')
      const history = yield* historyPage(kernel, { page: 'launch/plan' })
      assert.deepStrictEqual(
        history.revisions.map(revision => revision.kind),
        ['restore', 'agent', 'agent', 'agent'],
      )
      assert.strictEqual(firstOf(history.revisions).rev, 4, 'the restore is revision four, not a rewrite of revision one')
      live.close()
    }).pipe(Effect.provide(database)),
  )
})
