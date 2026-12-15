import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { draftsCreate, draftsUpdate } from '@notrecode/drafts'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { checkpointDue } from '../src/checkpoints.ts'
import { AgentPageEdit } from '../src/index.ts'
import {
  alice,
  bob,
  clientFrom,
  createPage,
  createSpace,
  database,
  firstOf,
  historyPage,
  pageDraft,
  plugins,
  push,
  settle,
  waitFor,
  writePage,
} from './harness.ts'

/** A plugin that records whether each `drafts.update` was sent by spaces, the flag the checkpoint guards on. */
const agentEditCapture = () => {
  const flags: Array<boolean> = []
  const plugin = definePlugin({
    id: 'capture-agent-edit',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(draftsUpdate).observe({
        name: 'capture',
        tap: event =>
          event._tag === 'Succeeded'
            ? Effect.map(AgentPageEdit, flag => {
                flags.push(flag)
              })
            : Effect.void,
      }),
    ]),
  })
  return { plugin, flags }
}

/**
 * A person types a page body through the drafts operations, so the spaces plugin learns about it from an `observe` on
 * `drafts.update` — the same seam every editor uses, whether it is the web textarea or a terminal. Revisions are bounded
 * by time and by author, so a live keystroke stream costs one row every minute instead of one per character.
 */
describe('spaces: human edit checkpoints', () => {
  it('decides due from the window and the author alone, with no storage read', () => {
    const base = { now: 10_000, checkpointSeconds: 60 }
    assert.isTrue(checkpointDue({ ...base, last: undefined, author: 'alice' }), 'a page with no revision is due at once')
    assert.isFalse(checkpointDue({ ...base, last: { at: 9_000, author: 'alice' }, author: 'alice' }))
    assert.isTrue(checkpointDue({ ...base, last: { at: 1_000, author: 'alice' }, author: 'bob' }), 'another author is due at once')
    assert.isFalse(checkpointDue({ ...base, now: 69_999, last: { at: 10_000, author: 'bob' }, author: 'bob' }), 'one millisecond early is not due')
    assert.isTrue(checkpointDue({ ...base, now: 70_000, last: { at: 10_000, author: 'bob' }, author: 'bob' }), 'the same author is due exactly at the window')
  })

  it.effect('writes one revision when the author changes or the window passed, never one per keystroke', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'start\n' })

      const revisions = Effect.flatMap(historyPage(kernel, { page: 'launch/plan' }), history => Effect.succeed(history.revisions))
      assert.strictEqual((yield* revisions).length, 1, 'creating the page wrote its first revision')

      // bob, another author: due at once, even inside the window.
      const bobEditor = clientFrom((yield* pageDraft(kernel, created.page.draftId)).state)
      bobEditor.append('bob one\n')
      yield* push(kernel, created.page.draftId, bobEditor, bob)
      const first = yield* waitFor(revisions, entries => entries.length === 2)
      assert.strictEqual(firstOf(first).kind, 'human')
      assert.strictEqual(firstOf(first).author, 'bob')
      assert.strictEqual(firstOf(first).text, 'start\nbob one\n', 'the checkpoint holds the text as it was when it was written')

      // bob again, inside the window: no new revision, whatever the number of keystrokes.
      bobEditor.append('bob two\n')
      yield* push(kernel, created.page.draftId, bobEditor, bob)
      yield* settle()
      assert.strictEqual((yield* revisions).length, 2, 'same author inside the window: no revision')

      // The window passed: the next edit by the same author checkpoints.
      yield* TestClock.setTime(62_000)
      bobEditor.append('bob three\n')
      yield* push(kernel, created.page.draftId, bobEditor, bob)
      const third = yield* waitFor(revisions, entries => entries.length === 3)
      assert.strictEqual(firstOf(third).kind, 'human')
      assert.strictEqual(firstOf(third).at, 62_000)
      assert.strictEqual(firstOf(third).text, 'start\nbob one\nbob two\nbob three\n')

      // A named draft is not a page body: its edits never write a space revision.
      const named = yield* kernel.invoke(draftsCreate, { text: 'not a page' })
      const namedEditor = clientFrom(named.state)
      namedEditor.append(' — edited')
      yield* push(kernel, named.draft.id, namedEditor, alice)
      yield* settle()
      assert.strictEqual((yield* revisions).length, 3, 'a draft no page owns is left alone')
      bobEditor.close()
      namedEditor.close()
    }).pipe(Effect.provide(database)),
  )

  it.effect('marks its own draft updates, so the checkpoint never sees them as a person’s', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const capture = agentEditCapture()
      const kernel = yield* makeKernelWithBus([...plugins(), capture.plugin])
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'team' } })
      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'start' })

      yield* writePage(kernel, { page: 'launch/plan', text: 'agent', baseVersion: created.version }, alice)
      yield* settle()
      assert.deepStrictEqual(capture.flags, [true], 'an edit spaces sends is marked as its own')

      const editor = clientFrom((yield* pageDraft(kernel, created.page.draftId)).state)
      editor.append('human')
      yield* push(kernel, created.page.draftId, editor, bob)
      yield* settle()
      assert.deepStrictEqual(capture.flags, [true, false], 'a person’s edit is not marked, so the checkpoint keeps it')
      editor.close()
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps the agent’s own edit out of the human checkpoint, even from another author', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernelWithBus(plugins())
      yield* createSpace(kernel, { title: 'Launch', scope: { kind: 'thread', ref: 'thread-1' } })
      const created = yield* createPage(kernel, { space: 'launch', title: 'Plan', text: 'start\n' })
      const revisions = Effect.flatMap(historyPage(kernel, { page: 'launch/plan' }), history => Effect.succeed(history.revisions))

      // bob checkpoints a human edit, so the newest revision is his.
      const editor = clientFrom((yield* pageDraft(kernel, created.page.draftId)).state)
      editor.append('bob\n')
      yield* push(kernel, created.page.draftId, editor, bob)
      yield* waitFor(revisions, entries => entries.length === 2)

      // alice edits through the plugin: another author, so without the guard the checkpoint would also fire.
      yield* writePage(kernel, { page: 'launch/plan', text: 'alice\n', baseVersion: 1 }, alice)
      yield* settle()
      const after = yield* revisions
      assert.deepStrictEqual(
        after.map(revision => [revision.kind, revision.author]),
        [
          ['agent', 'alice'],
          ['human', 'bob'],
          ['agent', 'agent:coder'],
        ],
        'one revision per agent edit, plus the human checkpoint: no human revision for the agent\u2019s own update',
      )
      editor.close()
    }).pipe(Effect.provide(database)),
  )
})
