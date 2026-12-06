// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Follow } from '../src/web/shell/follow.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { FollowTagMemory } from '../src/web/views/follow-tag-memory.ts'
import { FollowFrame, FollowFrameEvents, followTagDrag, FollowTagChip, FollowTagChipEvents } from '../src/web/views/follow-frame.ts'
import { shellUpdate } from './fixtures/shell-root.ts'

/**
 * Follow mode (M2, D2/D3/D7; rebuilt in owner round 40 on Figma's, tldraw's and Zed's): the focused thread tab tracks
 * where a participant is, never the follower's layout. While it follows, the page wears a frame in that person's colour
 * with their name and Stop on its top edge; Escape, Stop, a second press on their avatar or any own input ends it.
 */
describe('following a participant', () => {
  const update = shellUpdate()
  const started = () => update.init('').model
  const followed = (model: ShellModel) => update.update(model, ShellMessage.Followed({ participant: 'alice', name: 'Alice', color: 'green' })).model
  const named = (step: ReturnType<typeof update.update>) =>
    step.commands
      .flatMap(command => (command._tag === 'Interrupt' ? [] : [[command.name, command.args] as const]))
      .filter(([name]) => name === 'RevealFollowed')
  const panelIds = (model: ShellModel) => Object.keys(model.panels.layout.panels).sort()

  it('a move to another thread shows it in the focused tab and scrolls to the anchor, without changing the layout', () => {
    const following = followed(started())
    assert.deepStrictEqual(following.follow, { participant: 'alice', name: 'Alice', color: 'green', folded: false })
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'thread', anchor: 'm-40' }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2', 'the focused tab shows the thread alice is on')
    assert.deepStrictEqual(panelIds(moved.model), panelIds(following), 'no tab or split was added (D2)')
    assert.deepStrictEqual(named(moved), [['RevealFollowed', { messageId: 'm-40' }]])

    const scrolled = update.update(moved.model, ShellMessage.FollowMoved({ thread: 't2', panel: 'thread', anchor: 'm-41' }))
    assert.deepStrictEqual(named(scrolled), [['RevealFollowed', { messageId: 'm-41' }]], 'a move inside the thread only scrolls')
    assert.strictEqual(
      update.update(moved.model, ShellMessage.FollowMoved({ thread: null, panel: null, anchor: null })).model,
      moved.model,
      'nowhere moves nothing',
    )
  })

  it('the fold control tucks the tag away and keeps following; the status bar’s chip brings the tag back', () => {
    const following = followed(started())
    assert.isFalse(following.follow?.folded ?? true, 'a new follow shows its tag')
    const folded = update.update(following, ShellMessage.FoldedFollow()).model
    assert.strictEqual(folded.follow?.folded, true)
    assert.deepStrictEqual(folded.follow?.participant, 'alice', 'a tucked tag still follows her')
    const restored = update.update(folded, ShellMessage.RestoredFollow()).model
    assert.strictEqual(restored.follow?.folded, false)
    assert.strictEqual(update.update(started(), ShellMessage.RestoredFollow()).model.follow, null, 'nothing to bring back')
  })

  it('an own input ends it at once, with no Resume toast; a stopped follow moves nothing', () => {
    const following = followed(started())
    const stopped = update.update(following, ShellMessage.InterruptedFollow()).model
    assert.isNull(stopped.follow, 'the frame goes: that is the feedback (Figma, tldraw)')
    const ignored = update.update(stopped, ShellMessage.FollowMoved({ thread: 't9', panel: 'thread', anchor: 'm-1' }))
    assert.deepStrictEqual(named(ignored), [])
    assert.notStrictEqual(ShellRead.currentThreadId(ignored.model), 't9')
    assert.isNull(update.update(following, ShellMessage.Unfollowed()).model.follow)
    assert.deepStrictEqual(update.update(started(), ShellMessage.Followed({ participant: 'bob', name: 'Bob' })).model.follow, {
      participant: 'bob',
      name: 'Bob',
      color: null,
      folded: false,
    })
  })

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

describe('following someone who replays', () => {
  const update = shellUpdate()
  const named = (step: ReturnType<typeof update.update>) =>
    step.commands
      .flatMap(command => (command._tag === 'Interrupt' ? [] : [[command.name, command.args] as const]))
      .filter(([name]) => name === 'RevealFollowed')

  it('following someone who replays opens the same replay at their playhead, never a scroll', () => {
    const following = update.update(update.init('').model, ShellMessage.Followed({ participant: 'alice', name: 'Alice' })).model
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'replay', anchor: 'm-7:call-1' }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2')
    assert.deepStrictEqual(named(moved), [], 'a playhead is not a message to scroll to')
    const presented = moved.commands.flatMap(command => (command._tag !== 'Interrupt' && command.name === 'PresentReplay' ? [command.args] : []))
    assert.deepStrictEqual(presented, [{ participant: 'alice', name: 'Alice', at: 'm-7:call-1' }])
    const replaying = update.update(moved.model, ShellMessage.FollowReplayed({ participant: 'alice', name: 'Alice', at: 'm-7:call-1' }))
    const view = replaying.model.threads[replaying.model.currentPanel]?.threadView
    assert.strictEqual(view?.scrub?.status, 'loading')
    assert.deepStrictEqual(view?.scrub?.follow, { participant: 'alice', name: 'Alice', at: 'm-7:call-1', detached: false })
  })
})

describe('following an agent’s live work (owner round 40 council)', () => {
  const update = shellUpdate()

  it('each tool call the agent makes opens its row in the focused tab and scrolls to it: its diff, command or output', () => {
    const following = update.update(update.init('').model, ShellMessage.Followed({ participant: 'run:r1', name: 'agent r1' })).model
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'tool', anchor: 'call-7' }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2', 'the tab shows the thread the agent works in')
    const presented = moved.commands.flatMap(command => (command._tag !== 'Interrupt' && command.name === 'PresentTool' ? [command.args] : []))
    assert.deepStrictEqual(presented, [{ callId: 'call-7' }])
    const shown = update.update(moved.model, ShellMessage.FollowToolShown({ callId: 'call-7' }))
    assert.include(shown.model.threads[shown.model.currentPanel]?.threadView.expanded ?? [], 'call-7', 'the tool row is open')
    const revealed = shown.commands.flatMap(command => (command._tag !== 'Interrupt' && command.name === 'RevealCall' ? [command.args] : []))
    assert.deepStrictEqual(revealed, [{ root: 'thread-scroll', callId: 'call-7' }])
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
