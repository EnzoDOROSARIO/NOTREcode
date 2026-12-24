import { assert, describe, it } from '@effect/vitest'
import type { Command } from '@effect/ui'
import { ThreadViewMessage, ThreadViewPart, openThread } from '@notrecode/threads/web/thread-view-part'
import { maxPending } from '@notrecode/threads/web/attachments'

/**
 * Owner 2026-12-12: a message copied with its attachments and annotations, pasted back into the composer, puts its files in
 * the tray (their bytes, not the Markdown that names them) and its quoted passages back as annotations. The words are the
 * field's own paste; this is what the view does with the rest.
 */

/** What a Command was issued with; an `Interrupt` carries none. */
const argsOf = (command: Command.Command<unknown, unknown> | undefined) => (command === undefined || command._tag === 'Interrupt' ? undefined : command.args)

const thread = () => openThread(ThreadViewPart.init().model, 't1', 'Fix login', undefined)

const copied = (over: Partial<{ readonly files: ReadonlyArray<{ uri: string; name: string; mediaType: string; size: number }> }> = {}) => ({
  version: 1 as const,
  text: 'Here it is.',
  files: over.files ?? [{ uri: 'artifact:sha256:abc', name: 'shot.png', mediaType: 'image/png', size: 2048 }],
  quotes: [],
})

describe('files pasted into the composer', () => {
  const shot = new File(['a'], 'shot.png', { type: 'image/png' })
  const log = new File(['b'], 'log.txt', { type: 'text/plain' })
  const names = (model: ReturnType<typeof thread>) => model.arriving.map(entry => entry.file.name)

  it('show from the paste until their own read ends, whichever read ends first', () => {
    const first = ThreadViewPart.update(thread(), ThreadViewMessage.GotFiles({ files: [shot] })).model
    const both = ThreadViewPart.update(first, ThreadViewMessage.GotFiles({ files: [log] })).model
    assert.deepStrictEqual(names(both), ['shot.png', 'log.txt'])
    const item = { name: 'log.txt', mediaType: 'text/plain', size: 1, dataUrl: 'data:text/plain;base64,Yg==' }
    const landed = ThreadViewPart.update(both, ThreadViewMessage.AddedFiles({ read: 2, items: [item], tooLarge: [], unreadable: [] })).model
    assert.deepStrictEqual(names(landed), ['shot.png'])
    assert.deepStrictEqual(
      landed.pending.map(file => file.name),
      ['log.txt'],
    )
    const failed = ThreadViewPart.update(landed, ThreadViewMessage.FilesFailed({ read: 1, message: 'could not read the file' })).model
    assert.deepStrictEqual(names(failed), [])
    assert.strictEqual(failed.preparing, 0)
  })
})

describe('a message copied from this app and pasted into the composer', () => {
  it('reads its files back as pending attachments, and holds a Send pressed meanwhile like a paste of the files', () => {
    const stepped = ThreadViewPart.update(thread(), ThreadViewMessage.PastedCopy({ message: copied() }))
    assert.strictEqual(stepped.commands[0]?.name, 'RestoreCopied')
    assert.deepStrictEqual(argsOf(stepped.commands[0]), {
      threadId: 't1',
      files: [{ uri: 'artifact:sha256:abc', name: 'shot.png', mediaType: 'image/png', size: 2048 }],
    })
    assert.strictEqual(stepped.model.preparing, 1, 'the read is outstanding, so Send waits for it')
  })

  it('adds nothing for a copy that named no files, and no more than the composer still holds', () => {
    assert.deepStrictEqual(ThreadViewPart.update(thread(), ThreadViewMessage.PastedCopy({ message: copied({ files: [] }) })).commands, [])
    const full = {
      ...thread(),
      pending: Array.from({ length: maxPending }, () => ({ name: 'a.png', mediaType: 'image/png', size: 1, dataUrl: 'data:image/png;base64,AA==' })),
    }
    assert.deepStrictEqual(ThreadViewPart.update(full, ThreadViewMessage.PastedCopy({ message: copied() })).commands, [])
  })
})
