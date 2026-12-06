import { assert, describe, it } from '@effect/vitest'
import { pinnedThatFit } from '../src/web/shell/thread/header-fit.ts'

/** How many pinned chips a phone header keeps (`header-fit.ts`): the count the ⋯ takes the rest from. */
describe('pinned chips that fit a phone header', () => {
  const chip = (width: number) => ({ width, boxes: 1 })

  it('keeps chips in order while they and the gaps between them fit, and stops at the first that does not', () => {
    assert.strictEqual(pinnedThatFit({ chips: [chip(44), chip(44), chip(70)], room: 174, gap: 4 }), 3)
    assert.strictEqual(pinnedThatFit({ chips: [chip(44), chip(44), chip(70)], room: 150, gap: 4 }), 2)
    // A narrow chip after the one that overflowed stays out too: the bar never reorders by rank.
    assert.strictEqual(pinnedThatFit({ chips: [chip(44), chip(120), chip(10)], room: 100, gap: 4 }), 1)
    assert.strictEqual(pinnedThatFit({ chips: [chip(60)], room: 40, gap: 4 }), 0)
  })

  it('counts a gap only between laid-out boxes, and forgives a fraction of a pixel', () => {
    // An item that draws nothing (presence while it reads) adds neither width nor a gap.
    assert.strictEqual(pinnedThatFit({ chips: [chip(44), { width: 0, boxes: 0 }, chip(44)], room: 92, gap: 4 }), 3)
    assert.strictEqual(pinnedThatFit({ chips: [chip(44), chip(44)], room: 91.6, gap: 4 }), 2)
    assert.strictEqual(pinnedThatFit({ chips: [chip(44), chip(44)], room: 91, gap: 4 }), 1)
  })
})
