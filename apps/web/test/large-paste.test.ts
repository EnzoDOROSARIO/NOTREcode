import { assert, describe, it } from '@effect/vitest'
import { Attachments } from '../src/web/views/attachments.ts'

/** Ported from dshfiles' rich composer (`large-paste.ts`): a paste of 32 KiB or more goes in as a text file. */
describe('a large text paste', () => {
  it('is large from 32 KiB of UTF-8, whatever the characters', () => {
    assert.isFalse(Attachments.isLargePaste('a'.repeat(32 * 1024 - 1)))
    assert.isTrue(Attachments.isLargePaste('a'.repeat(32 * 1024)))
    assert.isTrue(Attachments.isLargePaste('é'.repeat(16 * 1024)))
    assert.isFalse(Attachments.isLargePaste('é'.repeat(16 * 1024 - 1)))
  })

  it('becomes a text file named after the local time of the paste', async () => {
    const text = 'x'.repeat(200 * 1024)
    const file = Attachments.pastedFile({ text, at: new Date(2026, 11, 5, 0, 7, 5) })
    assert.strictEqual(file.name, 'pasted-20261205-000705.txt')
    assert.strictEqual(file.type, 'text/plain')
    assert.strictEqual(await file.text(), text)
  })
})
