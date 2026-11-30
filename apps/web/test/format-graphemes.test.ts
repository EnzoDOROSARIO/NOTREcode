import { assert, describe, it } from '@effect/vitest'
import { Format } from '../src/web/format.ts'

/**
 * `Format.clip` cuts a thread title and a tool summary to a character budget. It used to slice UTF-16 units, so a title
 * whose last slot fell inside an astral emoji kept a lone surrogate, and a summary cut between a base letter and its
 * combining accent dropped the accent. Both come back as mojibake in the sidebar and in the timeline's tool rows.
 */

/** A cluster that a UTF-16 slice can cut in two: one high surrogate with no low surrogate after it, or the reverse. */
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const ellipses = (text: string): number => [...text].filter(character => character === '…').length

const clusters = (text: string): Array<string> => Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), part => part.segment)

/** Every cut ends on a whole cluster, carries one ellipsis and no broken pair. */
const assertWhole = (text: string, max: number): void => {
  assert.notMatch(text, loneSurrogate, `a cut at ${max} left a lone surrogate: ${JSON.stringify(text)}`)
  assert.isAtMost(text.length, max, `a cut at ${max} overran its budget: ${JSON.stringify(text)}`)
  assert.isTrue(text.endsWith('…'), `a cut at ${max} lost its ellipsis: ${JSON.stringify(text)}`)
  assert.strictEqual(ellipses(text), 1, `a cut at ${max} carries more than one ellipsis: ${JSON.stringify(text)}`)
  // The ellipsis has to stand alone: the cluster before it is not the ellipsis, and no cluster holds a stray mark.
  assert.strictEqual(clusters(text).at(-1), '…')
}

describe('a title cut at 60 characters', () => {
  it('drops an astral emoji that will not fit whole rather than keeping half of it', () => {
    // 58 letters, then the emoji: its two UTF-16 units straddle the 59th character the ellipsis leaves free.
    const title = Format.titleFrom(`${'a'.repeat(58)}🦊 tail`)
    assert.strictEqual(title, `${'a'.repeat(58)}…`)
    assertWhole(title, 60)
  })

  it('keeps an astral emoji that fits whole in the slot before the ellipsis', () => {
    const title = Format.titleFrom(`${'a'.repeat(57)}🦊 tail`)
    assert.strictEqual(title, `${'a'.repeat(57)}🦊…`)
    assertWhole(title, 60)
  })

  it('leaves a title that already fits untouched, without a reserved slot or an ellipsis', () => {
    assert.strictEqual(Format.titleFrom('a'.repeat(60)), 'a'.repeat(60))
    assert.strictEqual(Format.titleFrom('a'.repeat(61)), `${'a'.repeat(59)}…`)
    assert.strictEqual(Format.titleFrom('\n  Fix the login page\nmore'), 'Fix the login page')
    assert.strictEqual(Format.titleFrom('  two\t\tspaced   words  '), 'two spaced words')
  })
})

describe('a tool summary cut at its budget', () => {
  it('never detaches a combining accent from its base letter', () => {
    // `e\u0301` here is `e` plus U+0301: 78 letters put the base letter in the last free slot and the accent past it.
    const summary = Format.summarizeInput({ text: `${'a'.repeat(78)}e\u0301 tail` })
    assert.strictEqual(summary, `${'a'.repeat(78)}…`)
    assertWhole(summary, 80)
  })

  it('keeps a family emoji whole instead of cutting between its joined members', () => {
    const family = '👨‍👩‍👧‍👦'
    const summary = Format.summarizeInput({ text: `${'a'.repeat(10)}${family} tail` }, 20)
    assert.strictEqual(summary, `${'a'.repeat(10)}…`)
    assertWhole(summary, 20)
  })

  it('keeps a flag pair and a skin-toned emoji whole at every budget', () => {
    const clustersUsed = ['👩🏽‍🚀', '🇫🇷', 'e\u0301', '🦊', 'a', ' ']
    const text = Array.from({ length: 40 }, (_, index) => clustersUsed[index % clustersUsed.length]).join('')
    for (let max = 1; max <= 80; max += 1) {
      const summary = Format.summarizeInput({ text }, max)
      if (summary.length > max) continue // `text` is longer than every budget here, so this never fires: it guards max=0.
      assertWhole(summary, max)
    }
  })

  it('leaves a short summary alone', () => {
    assert.strictEqual(Format.summarizeInput({ text: 'hello' }), 'hello')
    assert.strictEqual(Format.summarizeInput({ path: 'a.ts', line: 3 }), 'path a.ts · line 3')
  })
})
