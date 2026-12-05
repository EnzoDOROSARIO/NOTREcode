import { assert, describe, it } from '@effect/vitest'
import { TipRules } from '../src/web/shell/tips.ts'

const tipDelay = TipRules.delay

/**
 * Owner round 17 (item 2): tooltips came too late. DSH's (Radix's TooltipProvider) and Linear's timing: a first tip
 * after a short rest, and the next one at once while the pointer moves from control to control.
 */
describe('web: tooltip timing', () => {
  it('waits a short rest before the first tip', () => {
    assert.strictEqual(tipDelay({ now: 10_000, lastHiddenAt: null }), 300)
    assert.strictEqual(tipDelay({ now: 10_000, lastHiddenAt: 2_000 }), 300)
  })

  it('shows the next tip at once while the pointer moves between tipped controls', () => {
    assert.strictEqual(tipDelay({ now: 10_000, lastHiddenAt: 10_000 }), 0)
    assert.strictEqual(tipDelay({ now: 10_400, lastHiddenAt: 10_000 }), 0)
    assert.strictEqual(tipDelay({ now: 10_401, lastHiddenAt: 10_000 }), 300)
  })
})
