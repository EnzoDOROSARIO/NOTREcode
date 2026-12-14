import { assert, describe, it } from '@effect/vitest'
import type { Command } from '@effect/ui'
import { ThreadViewMessage, ThreadViewPart, openThread } from '../src/web/shell/thread/thread-view-part.ts'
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
