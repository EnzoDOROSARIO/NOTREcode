import { assert, describe, it } from '@effect/vitest'
import { TipRules } from '../src/web/shell/tips.ts'

const anyCut = TipRules.anyCut
const tipPlacement = TipRules.placement

/**
 * Owner round 26 (item 2, r26-img1): a tab's tip sat over the tab strip, shifted sideways over the neighbouring tabs.
 * VS Code's and Chrome's tab hovercards hang under the tab, from its left edge, flipped and clamped to the window; and a
 * label's tip that repeats it shows only while the label is cut.
 */
const viewport = { width: 1280, height: 800 }
const tip = { width: 300, height: 24 }
const tab = { left: 500, top: 0, right: 640, bottom: 36, width: 140, height: 36 }

describe('web: where a tip sits', () => {
  it('hangs under a tab from its left edge, clear of the strip', () => {
    assert.deepStrictEqual(tipPlacement({ anchor: tab, tip, side: 'bottom', align: 'start', viewport }), { left: 500, top: 42 })
  })

  it('flips to the other side when its own side has no room, instead of covering the anchor', () => {
    // The default side is above: a control at the window's top edge gets its tip below it.
    const placed = tipPlacement({ anchor: tab, tip, side: 'top', align: 'center', viewport })
    assert.isAtLeast(placed.top, tab.bottom, 'below the control, not over it')
    const nearRight = { left: 1240, top: 300, right: 1270, bottom: 330, width: 30, height: 30 }
    const beside = tipPlacement({ anchor: nearRight, tip, side: 'right', align: 'center', viewport })
    assert.isAtMost(beside.left + tip.width, nearRight.left, 'left of a control with no room on its right')
  })

  it('stays inside the window', () => {
    const lastTab = { left: 1180, top: 0, right: 1280, bottom: 36, width: 100, height: 36 }
    assert.deepStrictEqual(tipPlacement({ anchor: lastTab, tip, side: 'bottom', align: 'start', viewport }), { left: 1280 - 300 - 6, top: 42 })
    const centered = tipPlacement({ anchor: { left: 0, top: 100, right: 30, bottom: 130, width: 30, height: 30 }, tip, side: 'top', align: 'center', viewport })
    assert.strictEqual(centered.left, 6)
  })
})

describe('web: when a label is cut', () => {
  it('is cut when it or any element inside it draws less than its text', () => {
    assert.isTrue(anyCut([{ scrollWidth: 200, clientWidth: 120 }]))
    assert.isTrue(
      anyCut([
        { scrollWidth: 140, clientWidth: 140 },
        { scrollWidth: 260, clientWidth: 90 },
      ]),
    )
  })

  it('is whole when everything fits', () => {
    assert.isFalse(
      anyCut([
        { scrollWidth: 140, clientWidth: 140 },
        { scrollWidth: 80, clientWidth: 90 },
      ]),
    )
    assert.isFalse(anyCut([]))
  })
})
