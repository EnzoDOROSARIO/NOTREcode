// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { maxPending } from '../src/ui/attachments.ts'
import { type Draft, type FileAction, DraftFiles } from '../src/ui/answer-files.ts'

/** The files of one question's answer: several uploads side by side, a failed one kept to send again, a removed one gone. */

const fileOf = (name: string) => new File([name], name, { type: 'text/plain' })
const [first, second] = [fileOf('first.txt'), fileOf('second.txt')]
const empty: Draft = { selected: ['Yes'], custom: '' }

const step = (draft: Draft, action: FileAction) => DraftFiles.change(draft, { id: 'q-1', threadId: 't-1', action }, event => event)
const after = (draft: Draft, ...actions: ReadonlyArray<FileAction>) => actions.reduce((next, action) => step(next, action).draft, draft)

const storedOf = (file: File): FileAction => ({
  _tag: 'Stored',
  files: [file],
  result: {
    stored: [
      {
        file,
        attachment: { _tag: 'AttachmentRef', name: file.name, mediaType: file.type, uri: `artifact:sha256:${'a'.repeat(64)}` },
        preview: { name: file.name, mediaType: file.type, size: file.size, dataUrl: 'data:text/plain,' },
      },
    ],
    failed: [],
    notice: '',
  },
})
const failedOf = (file: File): FileAction => ({ _tag: 'Stored', files: [file], result: { stored: [], failed: [file], notice: '' } })
const names = (draft: Draft) => (draft.attachments ?? []).map(file => file.name)

describe('the files of an answer', () => {
  it('holds the send until every upload ended, and a second upload keeps the first', () => {
    const both = after(empty, { _tag: 'Add', files: [first] }, { _tag: 'Add', files: [second] })
    assert.deepStrictEqual(both.arriving, [first, second])
    assert.include(DraftFiles.heldBy(both), 'still uploading')
    const one = after(both, storedOf(second))
    assert.include(DraftFiles.heldBy(one), 'still uploading')
    const done = after(one, storedOf(first))
    assert.strictEqual(DraftFiles.heldBy(done), '')
    assert.deepStrictEqual(names(done), ['second.txt', 'first.txt'])
    assert.deepStrictEqual(done.selected, ['Yes'], 'the choice is untouched')
  })

  it('keeps a failed file to retry or remove, and holds the send meanwhile', () => {
    const failed = after(empty, { _tag: 'Add', files: [first] }, failedOf(first))
    assert.include(DraftFiles.heldBy(failed), 'did not upload')
    const retried = step(failed, { _tag: 'Add', files: [first] })
    assert.isDefined(retried.command)
    assert.deepStrictEqual(retried.draft.failed, [])
    assert.deepStrictEqual(names(after(retried.draft, storedOf(first))), ['first.txt'])
    assert.strictEqual(DraftFiles.heldBy(after(failed, { _tag: 'Dismiss' })), '')
  })

  it('leaves out a file removed while it was on its way, whatever its upload came to', () => {
    const removed = after(empty, { _tag: 'Add', files: [first] }, { _tag: 'Drop', file: first })
    assert.strictEqual(DraftFiles.heldBy(removed), '')
    assert.deepStrictEqual(names(after(removed, storedOf(first))), [])
    assert.deepStrictEqual(after(removed, failedOf(first)).failed, [])
  })

  it('names the files over the limit and sends the rest', () => {
    const files = Array.from({ length: maxPending + 1 }, (_, index) => fileOf(`${String(index)}.txt`))
    const added = step(empty, { _tag: 'Add', files })
    assert.strictEqual(added.draft.arriving?.length, maxPending)
    assert.include(added.draft.notice ?? '', `${String(maxPending)}.txt`)
    assert.isUndefined(step(added.draft, { _tag: 'Add', files: [first] }).command, 'a full answer uploads nothing more')
  })
})
