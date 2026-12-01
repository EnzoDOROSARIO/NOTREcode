import { assert, describe, it } from '@effect/vitest'
import { childSettledText } from '../src/child-settled.ts'

/** The bound `maxEntryChars`: a `child-settled` entry is at most this many code points. */
const maxEntryChars = 300

const loneSurrogate = (points: ReadonlyArray<string>) =>
  points.filter(point => point.length === 1 && point.charCodeAt(0) >= 0xd800 && point.charCodeAt(0) <= 0xdfff)

describe('the child-settled line clips on code points', () => {
  it('cuts a 300-code-point entry between two emoji, never through one', () => {
    // `a` + ` — ` + `completed` + `: ` is 15 code points, so 283 x's fill index 0..297 and the cut falls on the first emoji.
    const text = childSettledText({ title: 'a', state: 'completed', reason: null, result: `${'x'.repeat(283)}${'😀'.repeat(10)}` })
    assert.strictEqual(text, `a — completed: ${'x'.repeat(283)}😀…`, 'the whole first emoji survives the cut')
    assert.lengthOf(Array.from(text), maxEntryChars, 'the bound counts code points, not UTF-16 code units')
    assert.deepStrictEqual(loneSurrogate(Array.from(text)), [], 'no lone surrogate reaches the coordinator prompt bytes')
  })

  it('clips an all-ASCII line to 300 code points ending in an ellipsis', () => {
    const text = childSettledText({ title: 'a', state: 'completed', reason: null, result: 'y'.repeat(400) })
    const points = Array.from(text)
    assert.lengthOf(points, maxEntryChars)
    assert.strictEqual(points.at(-1), '…')
    // 15 code points of prefix + 284 y's fill the 299 kept, then the ellipsis.
    assert.strictEqual(text, `a — completed: ${'y'.repeat(284)}…`)
  })

  it('leaves a short line exactly as it is', () => {
    assert.strictEqual(childSettledText({ title: 'apples', state: 'completed', reason: null, result: 'apples: 3' }), 'apples — completed: apples: 3')
    assert.strictEqual(childSettledText({ title: 'pears', state: 'failed', reason: 'timeout', result: null }), 'pears — failed (timeout)')
  })
})
