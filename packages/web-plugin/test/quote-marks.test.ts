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

  // Owner 2026-12-25: a passage over a list and its code blocks was saved, and nothing was highlighted. A selection's
  // text leaves out what cannot be selected (a code block's Copy, a file name's button), the message's own text does not.
  it('finds a passage across a code block, a file name and part of a list item, though its buttons are not in the quote', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<article data-message-id="m0">',
      '<p><strong>To try it on m1:</strong></p>',
      '<ol><li>In the menu bar, quit it.</li><li>Run the line below.',
      '<div><div><span>sh</span><span><button style="user-select: none">Copy</button></span></div><pre><code>open "Trial.app"</code></pre></div>',
      '</li><li>Tell me "mic trial started", see <button style="user-select: none"><span>notes.md</span></button> for more.</li></ol>',
      '<p style="display: none">not drawn</p><p>Then wait up to 18 seconds. Then stop.</p>',
      '</article>',
    ].join('')
    document.body.append(root)
    const covered = (text: string) => QuoteMarks.finder(root).locate({ text, messageId: 'm0' })?.toString().replace(/\s+/gu, ' ')
    const code = covered('To try it on m1:\n\nIn the menu bar, quit it.\nRun the line below.\nsh\nopen "Trial.app"\nTell me "mic')
    assert.isTrue(code?.startsWith('To try it on m1:'), code)
    assert.isTrue(code?.endsWith('Tell me "mic'), code)
    const file = covered('started", see  for more.\n\nThen wait up to 18 seconds. T')
    assert.isTrue(file?.startsWith('started", see'), file)
    assert.isTrue(file?.endsWith('18 seconds. T'), file)
    assert.strictEqual(covered('Run the li'), 'Run the li')
    assert.isUndefined(covered('Run the line above'))
    root.remove()
  })
})
