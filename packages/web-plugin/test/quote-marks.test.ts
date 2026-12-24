// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { QuoteMarks } from '../src/quote-marks.ts'

/** A timeline of drawn messages, each counting how often its whole text is read. */
const timeline = (texts: ReadonlyArray<string>) => {
  const root = document.createElement('div')
  const reads = texts.map(() => 0)
  texts.forEach((text, index) => {
    const message = document.createElement('article')
    message.setAttribute('data-message-id', `m${String(index)}`)
    const block = document.createElement('p')
    block.append(text)
    message.append(block)
    Object.defineProperty(message, 'textContent', {
      get: () => {
        reads[index] = (reads[index] ?? 0) + 1
        return block.textContent
      },
    })
    root.append(message)
  })
  return { root, reads }
}

describe('finding the quotes a page marks', () => {
  it('finds each in the message it names, else in the first that holds it, blind to line breaks', () => {
    const { root } = timeline(['the retry loop', 'again the retry loop', 'ship on\n  Friday'])
    const finder = QuoteMarks.finder(root)
    const where = (text: string, messageId: string) => {
      const range = finder.locate({ text, messageId })
      return range?.startContainer.parentElement?.closest('[data-message-id]')?.getAttribute('data-message-id')
    }
    assert.strictEqual(where('the retry loop', 'm1'), 'm1')
    assert.strictEqual(where('the retry loop', 'gone'), 'm0')
    assert.strictEqual(where('ship on Friday', 'm2'), 'm2')
    assert.isUndefined(where('nowhere', 'm1'))
  })

  // Owner 2026-12-24, 42 annotations on a long thread: each one read every drawn message, on every frame of an answer.
  it('reads a message once however many quotes it holds, and none a quote does not name', () => {
    const { root, reads } = timeline(['first passage, second passage', 'other words', 'third passage'])
    const finder = QuoteMarks.finder(root)
    for (let round = 0; round < 40; round += 1) {
      assert.isDefined(finder.locate({ text: round % 2 === 0 ? 'first passage' : 'second passage', messageId: 'm0' }))
    }
    assert.deepStrictEqual(reads, [1, 0, 0])
  })
})
