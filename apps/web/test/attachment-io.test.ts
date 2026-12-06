import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { readFiles } from '../src/web/shell/thread/attachment-io.ts'

/**
 * A dropped folder reaches the page as a `File` like any other (`DataTransfer.files`), with no bytes behind it: the
 * browser fails its read (Chrome: `NotFoundError`). This one fails the same way, so the read is proven per file.
 */
class DroppedFolder extends File {
  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    return new ReadableStream({ pull: controller => controller.error(new DOMException('A requested file or directory could not be found', 'NotFoundError')) })
  }
}

describe('reading dropped files', () => {
  it.effect('a folder dropped beside a file is named as unreadable, and the file is still attached', () =>
    Effect.gen(function* () {
      const read = yield* readFiles([new DroppedFolder([], 'src', { type: '' }), new File(['# Notes\n'], 'notes.md', { type: 'text/markdown' })])
      assert.deepStrictEqual(
        read.items.map(item => item.name),
        ['notes.md'],
      )
      assert.deepStrictEqual(read.unreadable, ['src'])
      assert.deepStrictEqual(read.tooLarge, [])
    }),
  )
})
