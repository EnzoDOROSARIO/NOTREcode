// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Follow } from '../src/web/follow.ts'
import { FollowFrame, FollowFrameEvents, followTagDrag, FollowTagChip, FollowTagChipEvents } from '../src/web/follow-frame.ts'
import { FollowTagMemory } from '../src/web/follow-tag-memory.ts'

/**
 * Follow mode (M2, D2/D3/D7; rebuilt in owner round 40 on Figma's, tldraw's and Zed's): while the page follows, it wears a
 * frame in that person's colour with their name and Stop on its top edge; Escape, Stop, a second press on their avatar
 * or any own input ends it. What the shell does with a move is `apps/web/test/follow.test.ts`.
 */
describe('what ends following', () => {
  it('a press on a follow control (an avatar, the frame’s Stop) is not an own input that ends it; Escape always is', () => {
    const avatar = document.createElement('button')
    avatar.setAttribute('data-follow-control', '')
    const inner = document.createElement('span')
    avatar.append(inner)
    const elsewhere = document.createElement('div')
    document.body.append(avatar, elsewhere)
    try {
      assert.isFalse(Follow.ends(new PointerEvent('pointerdown'), inner), 'the avatar’s own press decides: follow another or stop')
      assert.isTrue(Follow.ends(new PointerEvent('pointerdown'), elsewhere))
      assert.isTrue(Follow.ends(new KeyboardEvent('keydown', { key: 'Escape' }), avatar), 'Escape stops, wherever the focus is')
      assert.isFalse(Follow.ends(new KeyboardEvent('keydown', { key: 'Enter' }), avatar))
      assert.isTrue(Follow.ends(new WheelEvent('wheel'), elsewhere))
    } finally {
      avatar.remove()
      elsewhere.remove()
    }
  })
})

/**
 * The tag a follow hangs on the page (owner ask): a person drags it anywhere inside the window or nudges it with the arrow
 * keys, this browser keeps the spot, and the fold control tucks it into a status-bar chip that brings it back. Until then
 * it stands on the page's bottom edge, so it never covers the tab strip's close buttons (owner round 44).
 */
describe('the following tag moves, docks and tucks away', () => {
  const tag = Locator.attr('id', 'follow-frame-tag')
  const frame = Locator.attr('id', 'follow-frame')
  const styleOf = (s: { readonly get: (locator: Locator.Locator) => { readonly attrs?: Readonly<Record<string, string | undefined>> | undefined } }) =>
    s.get(tag).attrs?.style ?? ''
  const forgetSpot = Effect.sync(() => globalThis.localStorage.clear())
  const spotStored = Effect.sync(() => JSON.parse(globalThis.localStorage.getItem(FollowTagMemory.key) ?? 'null'))

  it.effect('docks on the page’s bottom edge, where no tab’s close button is, and an arrow key moves it from there', () =>
    Effect.gen(function* () {
      yield* forgetSpot
      const s = yield* HtmlScene.make(FollowFrame, { name: 'Bea', color: 'green', folded: false })
      s.expect(tag).toHaveAttribute('data-dock', 'panel')
      assert.notInclude(styleOf(s), 'top:', 'its docked style stands it on the bottom edge, not a spot hung from the top')
      s.keydown(Locator.attr('id', 'follow-frame-name'), 'ArrowUp')
      s.expect(tag).toHaveAttribute('data-dock', 'free')
      assert.include(styleOf(s), 'left:50%')
      assert.include(styleOf(s), 'top:98%')
    }),
  )

  it.effect('a drag leaves the tag where it was dropped, and this browser keeps the spot', () =>
    Effect.gen(function* () {
      yield* forgetSpot
      const s = yield* HtmlScene.make(FollowFrame, { name: 'Bea', color: 'green', folded: false })
      s.drop(frame, { data: { [followTagDrag]: 'tag' }, x: 256, y: 192, width: 1024, height: 768 })
      s.expect(tag).toHaveAttribute('data-dock', 'free')
      assert.include(styleOf(s), 'left:25%')
      assert.include(styleOf(s), 'top:25%')
      assert.deepStrictEqual(yield* spotStored, { x: 0.25, y: 0.25 })
      // A reload docks nothing: the next page mounts the tag where this one left it.
      const next = yield* HtmlScene.make(FollowFrame, { name: 'Bea', color: 'green', folded: false })
      next.expect(tag).toHaveAttribute('data-dock', 'free')
      assert.include(styleOf(next), 'left:25%')
    }),
  )

  it.effect('a drop past an edge, or an arrow key on the handle, keeps the tag inside the window and remembers it', () =>
    Effect.gen(function* () {
      yield* forgetSpot
      const s = yield* HtmlScene.make(FollowFrame, { name: 'Bea', color: 'green', folded: false })
      s.drop(frame, { data: { [followTagDrag]: 'tag' }, x: 2000, y: 900, width: 1024, height: 768 })
      assert.include(styleOf(s), 'left:100%', 'a drop past the edge stops at it')
      assert.include(styleOf(s), 'top:100%')
      // The name is the handle and takes the focus: an arrow key moves the tag a step, as dragging it would.
      s.keydown(Locator.attr('id', 'follow-frame-name'), 'ArrowLeft')
      assert.include(styleOf(s), 'left:98%')
      s.keydown(Locator.attr('id', 'follow-frame-name'), 'ArrowUp')
      assert.include(styleOf(s), 'top:98%')
      assert.deepStrictEqual(yield* spotStored, { x: 0.98, y: 0.98 })
    }),
  )

  it.effect('the fold control tucks the tag into a status-bar chip that brings it back, and × still stops following', () =>
    Effect.gen(function* () {
      yield* forgetSpot
      const s = yield* HtmlScene.make(FollowFrame, { name: 'Bea', color: 'green', folded: false })
      s.click(Locator.attr('id', 'follow-frame-fold')).emitted(FollowFrameEvents.Fold())
      s.click(Locator.attr('id', 'follow-frame-stop')).emitted(FollowFrameEvents.Stop())
      // Folded, the page still wears her outline and the tag is gone: the status bar carries it.
      const folded = yield* HtmlScene.make(FollowFrame, { name: 'Bea', color: 'green', folded: true })
      folded.expect(frame).toHaveAttribute('data-color', 'green')
      assert.isUndefined(folded.query(tag))
      const chip = yield* HtmlScene.make(FollowTagChip, { name: 'Bea', color: 'green' })
      chip.expect(Locator.attr('id', 'follow-status-chip')).toHaveText('Following Bea')
      chip.expect(Locator.attr('id', 'follow-status-chip')).toHaveAttribute('data-follow-control', '')
      chip.expect(Locator.attr('id', 'follow-status-chip')).toHaveAttribute('aria-label', 'Following Bea: show the tag again')
      chip.click(Locator.attr('id', 'follow-status-chip')).emitted(FollowTagChipEvents.Restore())
    }),
  )
})

describe('the follow frame', () => {
  it.effect('frames the page in the person’s colour with their name and Stop on its top edge', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FollowFrame, { name: 'Bea', color: 'green', folded: false })
      s.expect(Locator.attr('id', 'follow-frame')).toHaveAttribute('data-color', 'green')
      s.expect(Locator.attr('id', 'follow-frame')).toHaveAttribute('role', 'status')
      s.expect(Locator.attr('id', 'follow-frame-name')).toHaveText('Following Bea')
      s.expect(Locator.attr('id', 'follow-frame-stop')).toHaveAttribute('aria-label', 'Stop following Bea')
      s.expect(Locator.attr('id', 'follow-frame-stop')).toHaveAttribute('data-follow-control', '')
      s.click(Locator.attr('id', 'follow-frame-stop')).emitted(FollowFrameEvents.Stop())
    }),
  )

  it.effect('a person with no colour yet wears the accent', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FollowFrame, { name: 'Bob', color: null, folded: false })
      s.expect(Locator.attr('id', 'follow-frame')).toHaveAttribute('data-color', 'cobalt')
    }),
  )
})
