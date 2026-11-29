import { assert, describe, it } from '@effect/vitest'
import type { Rect } from '../src/render/screen.ts'
import type { Focus } from '../src/app/model.ts'
import { type PaneFrame, type PaneIntent, PanePolicy } from '../src/app/pane-policy.ts'

/**
 * The pane policy is pure geometry plus the one focus the drawn frame can give a key. A terminal that is too narrow gets
 * a full-width pane instead of a squeezed pair, Zoom remembers what it widened, and no request ever leaves the focus on
 * a pane the frame did not draw.
 */

const sizes = [
  { width: 40, height: 10 },
  { width: 60, height: 20 },
  { width: 79, height: 24 },
  { width: 80, height: 24 },
  { width: 120, height: 40 },
  { width: 140, height: 40 },
] as const

const intents: ReadonlyArray<PaneIntent> = ['auto', 'split', 'threads', 'transcript']
const focuses: ReadonlyArray<Focus> = ['sidebar', 'timeline', 'composer', 'card']

const at = (size: { readonly width: number; readonly height: number }, intent: PaneIntent, focus: Focus = 'composer'): PaneFrame =>
  PanePolicy.resolve({ size, intent, focus, composerHeight: 4 })

const regions = (frame: PaneFrame): ReadonlyArray<{ readonly name: string; readonly rect: Rect }> =>
  [
    { name: 'sidebar', rect: frame.sidebar },
    { name: 'timeline', rect: frame.timeline },
    { name: 'composer', rect: frame.composer },
    { name: 'status', rect: frame.status },
  ].flatMap(entry => (entry.rect === null ? [] : [{ name: entry.name, rect: entry.rect }]))

const area = (rect: { readonly width: number; readonly height: number } | null) => (rect === null ? 0 : rect.width * rect.height)

const overlap = (left: Rect, right: Rect) =>
  Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x)) *
  Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y))

describe('pane policy', () => {
  for (const size of sizes)
    for (const intent of intents)
      describe(`${size.width}×${size.height} ${intent}`, () => {
        it('draws no overlapping region, all inside the terminal', () => {
          for (const focus of focuses) {
            const frame = at(size, intent, focus)
            const drawn = regions(frame).filter(entry => entry.rect.width > 0 && entry.rect.height > 0)
            for (let left = 0; left < drawn.length; left++)
              for (let right = left + 1; right < drawn.length; right++) {
                const first = drawn[left]
                const second = drawn[right]
                if (first === undefined || second === undefined) continue
                assert.strictEqual(overlap(first.rect, second.rect), 0, `${first.name} and ${second.name} do not overlap`)
              }
            for (const entry of drawn) {
              assert.isAtLeast(entry.rect.x, 0, `${entry.name} starts inside`)
              assert.isAtLeast(entry.rect.y, 0, `${entry.name} starts inside`)
              assert.isAtMost(entry.rect.x + entry.rect.width, size.width, `${entry.name} ends inside`)
              assert.isAtMost(entry.rect.y + entry.rect.height, size.height, `${entry.name} ends inside`)
            }
            assert.strictEqual(frame.status.y, size.height - 1, 'the status line stays on the last row')
            assert.strictEqual(frame.status.width, size.width, 'the status line spans the terminal')
          }
        })

        it('gives every request a focus the frame can draw', () => {
          for (const focus of focuses) {
            const frame = at(size, intent, focus)
            assert.isFalse(frame.tooSmall, 'the smallest tested size is usable')
            if (frame.focus === 'sidebar') assert.isNotNull(frame.sidebar, 'a sidebar focus has a sidebar')
            if (frame.focus === 'timeline') assert.isAbove(area(frame.timeline), 0, 'a timeline focus has a timeline')
            if (frame.focus === 'composer') assert.isAbove(area(frame.composer), 0, 'a composer focus has a composer')
          }
        })
      })

  it('auto splits at 80 and gives a narrower terminal one full-width pane', () => {
    assert.strictEqual(at({ width: 60, height: 20 }, 'auto').mode, 'transcript')
    assert.strictEqual(at({ width: 79, height: 24 }, 'auto').mode, 'transcript')
    assert.strictEqual(at({ width: 80, height: 24 }, 'auto').mode, 'split')
    assert.strictEqual(at({ width: 140, height: 40 }, 'auto').mode, 'split')
    const narrow = at({ width: 60, height: 20 }, 'auto')
    assert.isNull(narrow.sidebar, 'no sidebar is squeezed in')
    assert.strictEqual(narrow.timeline.width, 60, 'the transcript takes the whole width')
  })

  it('never squeezes an explicit split into a hidden sidebar', () => {
    const narrow = at({ width: 60, height: 20 }, 'split', 'sidebar')
    assert.strictEqual(narrow.mode, 'transcript')
    assert.isNull(narrow.sidebar)
    assert.notStrictEqual(narrow.focus, 'sidebar', 'the keys never land on a pane the frame did not draw')
    assert.isAbove(area(narrow.composer), 0, 'the user can still type')
  })

  it('keeps the intent across a resize round trip', () => {
    const narrow = at({ width: 60, height: 20 }, 'auto')
    const wide = at({ width: 140, height: 40 }, 'auto')
    const back = at({ width: 60, height: 20 }, 'auto')
    assert.strictEqual(narrow.mode, back.mode)
    assert.strictEqual(wide.mode, 'split')
    assert.strictEqual(at({ width: 140, height: 40 }, 'transcript').mode, 'transcript', 'an explicit zoom survives growing')
    assert.strictEqual(at({ width: 60, height: 20 }, 'transcript').mode, 'transcript')
    assert.strictEqual(at({ width: 140, height: 40 }, 'threads').mode, 'threads')

    // Growing and shrinking with the same focused pane returns the same focus: the geometry decides, the intent persists.
    for (const focus of focuses) {
      const start = at({ width: 80, height: 24 }, 'auto', focus)
      const grown = at({ width: 140, height: 40 }, 'auto', start.focus)
      const shrunk = at({ width: 80, height: 24 }, 'auto', grown.focus)
      assert.strictEqual(shrunk.focus, start.focus)
    }
  })

  it('toggles to a full-width pane and back, at every size', () => {
    for (const size of sizes)
      for (const intent of intents) {
        const frame = at(size, intent, 'composer')
        const swapped = PanePolicy.toggle({ mode: frame.mode, focus: frame.focus, width: size.width })
        const swappedFrame = at(size, swapped, frame.focus)
        assert.isFalse(swappedFrame.tooSmall)
        if (frame.mode === 'split') {
          assert.notStrictEqual(swappedFrame.mode, 'split', 'the swap widens one pane')
          if (swappedFrame.sidebar !== null) assert.strictEqual(swappedFrame.sidebar.width, size.width, 'the widened pane takes the width')
          else assert.strictEqual(swappedFrame.timeline.width, size.width, 'the widened pane takes the width')
        } else if (size.width < 80) assert.notStrictEqual(swappedFrame.mode, frame.mode, 'narrow terminals swap full-width panes')
        else assert.strictEqual(swappedFrame.mode, 'split')

        const restored = PanePolicy.toggle({ mode: swappedFrame.mode, focus: swappedFrame.focus, width: size.width })
        const restoredFrame = at(size, restored, swappedFrame.focus)
        assert.isFalse(restoredFrame.tooSmall)
        if (frame.mode === 'split') assert.notStrictEqual(restoredFrame.mode, swappedFrame.mode, 'a second press leaves the widened pane')
      }
  })

  it('widens the threads list from the sidebar and the transcript from the composer', () => {
    assert.strictEqual(PanePolicy.toggle({ mode: 'split', focus: 'sidebar', width: 120 }), 'threads')
    assert.strictEqual(PanePolicy.toggle({ mode: 'split', focus: 'timeline', width: 120 }), 'transcript')
    assert.strictEqual(PanePolicy.toggle({ mode: 'transcript', focus: 'composer', width: 120 }), 'auto')
    assert.strictEqual(PanePolicy.toggle({ mode: 'threads', focus: 'sidebar', width: 120 }), 'auto')
  })

  it('reveals the sidebar at any width, full width when there is no room to split', () => {
    for (const size of sizes) {
      const shown = PanePolicy.revealSidebar(at(size, 'auto').mode)
      const frame = at(size, shown, 'sidebar')
      assert.isNotNull(frame.sidebar, `${size.width}×${size.height} can show the threads list`)
      assert.strictEqual(frame.focus, 'sidebar', 'and the keys can reach it')
    }
    assert.strictEqual(PanePolicy.revealSidebar('split'), 'auto')
    assert.strictEqual(PanePolicy.revealSidebar('transcript'), 'threads')
  })

  it('reports a terminal below the minimum instead of drawing a broken frame', () => {
    for (const size of [
      { width: 39, height: 9 },
      { width: 10, height: 4 },
    ]) {
      const frame = at(size, 'auto', 'timeline')
      assert.isTrue(frame.tooSmall)
      assert.isNull(frame.sidebar)
      assert.strictEqual(area(frame.timeline), 0)
      assert.strictEqual(area(frame.composer), 0)
      assert.isAtMost(frame.status.height, 1)
    }
  })
})
