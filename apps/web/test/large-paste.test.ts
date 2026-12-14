import { assert, describe, it } from '@effect/vitest'
import { Attachments } from '@notrecode/threads/web/attachments'

/** Ported from dshfiles' rich composer (`large-paste.ts`): a paste of 32 KiB or 100 lines or more goes in as a text file. */
describe('a large text paste', () => {
  it('is large from 32 KiB of UTF-8, whatever the characters', () => {
    assert.isFalse(Attachments.isLargePaste('a'.repeat(32 * 1024 - 1)))
    assert.isTrue(Attachments.isLargePaste('a'.repeat(32 * 1024)))
    assert.isTrue(Attachments.isLargePaste('é'.repeat(16 * 1024)))
    assert.isFalse(Attachments.isLargePaste('é'.repeat(16 * 1024 - 1)))
  })

  // Dogfood 2026-12-05 d-web #9: 400 lines of log (31 KB) went inline and grew the composer to 320 px of log. Claude.ai
  // and ChatGPT attach a long paste by its length in lines too, not only its bytes.
  it('is large from 100 lines, however few bytes they hold', () => {
    assert.isFalse(Attachments.isLargePaste('x\n'.repeat(99)))
    assert.isTrue(Attachments.isLargePaste('x\n'.repeat(99) + 'x'))
    assert.isTrue(Attachments.isLargePaste('line\r\n'.repeat(400)))
  })

  it('becomes a text file named after the local time of the paste', async () => {
    const text = 'x'.repeat(200 * 1024)
    const file = Attachments.pastedFile({ text, at: new Date(2026, 11, 5, 0, 7, 5) })
    assert.strictEqual(file.name, 'pasted-20261205-000705.txt')
    assert.strictEqual(file.type, 'text/plain')
    assert.strictEqual(await file.text(), text)
  })
})
