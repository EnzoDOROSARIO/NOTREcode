import { assert, describe, it } from '@effect/vitest'
import { TipRules } from '../src/web/shell/tips.ts'

const tipDelay = TipRules.delay

/**
 * Owner round 29 (item 3): tooltips came too soon (300 ms) and flickered over the page as the pointer crossed it. macOS
 * and VS Code's timing: a calmer first tip, then the next one at once while the pointer moves from control to control.
 */
describe('web: tooltip timing', () => {
  it('waits a calm rest before the first tip', () => {
    assert.strictEqual(tipDelay({ now: 10_000, lastHiddenAt: null }), 650)
    assert.strictEqual(tipDelay({ now: 10_000, lastHiddenAt: 2_000 }), 650)
  })

  it('shows the next tip at once while the pointer moves between tipped controls', () => {
    assert.strictEqual(tipDelay({ now: 10_000, lastHiddenAt: 10_000 }), 0)
    assert.strictEqual(tipDelay({ now: 10_500, lastHiddenAt: 10_000 }), 0)
    assert.strictEqual(tipDelay({ now: 10_501, lastHiddenAt: 10_000 }), 650)
  })

  it('never shows a hover tip to a finger: a touch screen has no hover to rest on', () => {
    assert.isFalse(TipRules.hovers('touch'))
    assert.isTrue(TipRules.hovers('mouse'))
    assert.isTrue(TipRules.hovers('pen'))
  })
})
