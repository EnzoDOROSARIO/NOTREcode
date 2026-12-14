// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { openThread, ThreadViewMessage, ThreadViewPart } from '../src/web/shell/thread/thread-view-part.ts'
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
    Drafts.keep('', '', [])
    Drafts.keep('', prompt, [])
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
    Drafts.keep(acked.model.threadId, acked.model.draft, acked.model.pending)

    assert.isNull(Drafts.read(''), 'the next New thread page starts empty')
    assert.isNull(Drafts.read(created), 'nothing is left under the thread the message created')
    const next = openThread(acked.model, '', 'New thread', undefined)
    assert.strictEqual(next.draft, '')
    assert.deepStrictEqual(next.pending, [])
  })
})
