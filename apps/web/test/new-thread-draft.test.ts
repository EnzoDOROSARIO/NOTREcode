// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { openThread, ThreadViewMessage, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Drafts } from '@notrecode/threads/web/draft-store'

/**
 * QA 2026-12-11 row 5: after a thread's first message was answered, a reload and "New thread" showed that first prompt
 * again as an unsent draft, Send enabled. The browser kept it under the New thread page's key, and the ack cleared the
 * created thread's key instead.
 *
 * The steps are the page's: the New thread page draws (that is `Drafts.keep` on every draw), the first message creates the
 * thread, and the ack clears the draft. The created thread's draft follows its id, so nothing is left for the next New
 * thread page to show.
 */

const prompt = 'WEB-QS-1211-COLD first turn. To exercise streaming, print the integers 1 through 100.'
const created = 'thread-created-q4'

describe('a new thread draft once its first message is answered', () => {
  it('leaves no draft for the next New thread page, and keeps none under the thread it created', () => {
    globalThis.localStorage.clear()

    // The New thread page draws empty, then draws the person's prompt: the browser keeps it under the `new` key.
    Drafts.keep('', { draft: '', pending: [], place: null, sent: null })
    Drafts.keep('', { draft: prompt, pending: [], place: null, sent: null })
    assert.strictEqual(Drafts.read('')?.draft, prompt)

    const page = openThread(ThreadViewPart.init().model, '', 'New thread', undefined)
    assert.strictEqual(page.draft, prompt, 'the New thread page starts from the kept draft')

    const sending = ThreadViewPart.update(page, ThreadViewMessage.Submitted({}))
    const made = ThreadViewPart.update(
      sending.model,
      ThreadViewMessage.CreatedThread({ threadId: created, title: prompt, text: prompt, correlationId: 'q4-1', posted: false }),
    )
    const acked = ThreadViewPart.update(made.model, ThreadViewMessage.StartedRun({ runId: 'run-1' }))
    assert.strictEqual(acked.model.threadId, created)
    assert.strictEqual(acked.model.draft, '', 'the ack clears the draft this page sent')
    // The draw of the thread it now shows: the same call `composerView` makes.
    Drafts.keep(acked.model.threadId, { draft: acked.model.draft, pending: acked.model.pending, place: acked.model.queuePlace, sent: null })

    assert.isNull(Drafts.read(''), 'the next New thread page starts empty')
    assert.isNull(Drafts.read(created), 'nothing is left under the thread the message created')
    const next = openThread(acked.model, '', 'New thread', undefined)
    assert.strictEqual(next.draft, '')
    assert.deepStrictEqual(next.pending, [])
  })
})

// Owner 2026-12-23: an edited queued message goes back where it stood, also when the page was left in the middle of the edit.
describe('a queued message being edited when its thread is left', () => {
  it('keeps its place in the queue with the draft, and a new message there has none', () => {
    globalThis.localStorage.clear()
    const page = openThread(ThreadViewPart.init().model, 't-edit', 'Edited', undefined)
    const editing = ThreadViewPart.update(page, ThreadViewMessage.RestoredQueued({ text: 'second', files: [], place: 7 })).model
    const typed = ThreadViewPart.update(editing, ThreadViewMessage.ComposerTyped({ value: 'second, better' })).model

    const elsewhere = openThread(typed, 't-other', 'Another thread', undefined)
    assert.isNull(elsewhere.queuePlace, 'the place belongs to the thread it was edited in')
    const back = openThread(elsewhere, 't-edit', 'Edited', undefined)
    assert.strictEqual(back.draft, 'second, better')
    assert.strictEqual(back.queuePlace, 7)

    ThreadViewPart.update(back, ThreadViewMessage.ComposerTyped({ value: '' }))
    assert.isNull(openThread(elsewhere, 't-edit', 'Edited', undefined).queuePlace, 'an emptied draft leaves no place behind')
  })
})
