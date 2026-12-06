// @vitest-environment happy-dom
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { AskConfirm, Land, Load, Message, TurnLandNoDeps, WorkspaceChipNoDeps, WorkspacePlaceNoDeps } from '../src/ui/workspace-chip.ts'

/**
 * Owner round 38: the header keeps only Land, while there are revisions to land, behind the same confirmation the
 * Workspaces panel asks (its body lists what lands, names the workspace and says nothing is pushed); where the thread
 * works moves to the meter line under the composer as dshfiles' "Own workspace", whose menu opens its history or Land.
 */

const revisions = [
  { changeId: 'k1', description: 'feat: the app is ready' },
  { changeId: 'k2', description: 'fix: the flaky test\nsecond line, not in the confirmation' },
]

const where = (
  over: Partial<{ name: string; base: string; ahead: number; vcs: string; revisions: ReadonlyArray<{ changeId: string; description: string }> }> = {},
) => ({
  name: 'thread-t1',
  base: 'main',
  ahead: 2,
  vcs: 'jj',
  revisions,
  ...over,
})

const loaded = (over: Parameters<typeof where>[0] = {}) => Message.Loaded({ thread: 't1', where: where(over) })

const chip = Locator.attr('id', 'workspace-place-t1')
const land = Locator.attr('data-land', '2')

/** The question the Land button asks: what the person reads before anything moves. */
const landAsk = AskConfirm.make({
  title: 'Land 2 revisions into main?',
  body: "feat: the app is ready\nfix: the flaky test\n\nFrom the thread's own workspace thread-t1 (jj). Rebases onto main, then moves it. Nothing is pushed.",
  confirmLabel: 'Land',
})

describe('the header Land and the meter line’s Own workspace', () => {
  it.effect('the header draws only Land, with the revisions to land; where the thread works is the meter line’s', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded())
      s.expect(land).toHaveText('2 to land')
      s.expect(land).toHaveAttribute('aria-label', 'Land 2 revisions into main')
      s.expect(chip).toBeAbsent()
      const place = yield* HtmlScene.make(WorkspacePlaceNoDeps, {})
      place.resolve(Load, loaded())
      place.expect(chip).toHaveAttribute('aria-label', 'Own workspace thread-t1, 2 ahead of main')
      place.expect(chip).toHaveText('Own workspace')
      place.expect(land).toBeAbsent()
      place
        .childEmit(Menu, 'workspace-menu', MenuEvents.Picked({ value: 'history' }))
        .emitted(IslandEvents.OpenPanel({ kind: 'vcs-history', params: { threadId: 't1' } }))
    }),
  )

  it.effect('pressing Land asks, a Confirm integrates, and the chip reads again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded())
      s.click(land).expectExact(landAsk)
      s.resolve(AskConfirm, Message.Confirmed()).expectExact(Land.make({ thread: 't1' }))
      // The write in flight is the button's state: it says so and cannot be pressed again.
      s.expect(land).toHaveAttribute('aria-busy', 'true')
      s.expect(land).toHaveAttribute('disabled', '')
      s.resolve(Land, Message.Landed({ base: 'main', revisions: ['k1', 'k2'], conflicts: [], baseAdvanced: true, upToDate: false, note: null })).expectExact(
        Load.make(),
      )
      s.resolve(Load, loaded({ ahead: 0, revisions: [] }))
      s.expect(Locator.attr('data-land', '0')).toBeAbsent()
      s.expect(land).toBeAbsent()
    }),
  )

  it.effect('a Cancel lands nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded())
      s.click(land).expectExact(landAsk)
      s.resolve(AskConfirm, Message.Cancelled()).expectNone()
      s.expect(land).toHaveAttribute('aria-busy', 'false')
    }),
  )

  it.effect('names the conflicts and keeps the button, so the next step is a person resolving them', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded())
      s.click(land).expectExact(landAsk)
      s.resolve(AskConfirm, Message.Confirmed()).expectExact(Land.make({ thread: 't1' }))
      s.resolve(
        Land,
        Message.Landed({ base: 'main', revisions: ['k1', 'k2'], conflicts: ['k1', 'k2'], baseAdvanced: false, upToDate: false, note: null }),
      ).expectExact(Load.make())
      s.expect(Locator.attr('data-land-error', '')).toHaveText('2 conflicted revisions against main: resolve them, then Land again.')
      s.resolve(Load, loaded())
      s.expect(land).toExist()
      s.expect(land).toHaveAttribute('aria-busy', 'false')
    }),
  )

  it.effect("Own workspace's Land row asks the same question, so a phone and a keyboard reach it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspacePlaceNoDeps, {})
      s.resolve(Load, loaded())
      s.childEmit(Menu, 'workspace-menu', MenuEvents.Picked({ value: 'land' })).expectExact(landAsk)
      s.resolve(AskConfirm, Message.Cancelled()).expectNone()
    }),
  )

  it.effect('says nothing to land when the workspace sits on its base: the header draws nothing at all', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded({ ahead: 0, revisions: [] }))
      s.expect(Locator.attr('data-land')).toBeAbsent()
      s.expect(Locator.attr('data-workspace-chip', 'landed')).toExist()
      const place = yield* HtmlScene.make(WorkspacePlaceNoDeps, {})
      place.resolve(Load, loaded({ ahead: 0, revisions: [] }))
      place.expect(chip).toHaveAttribute('aria-label', 'Own workspace thread-t1, on main')
    }),
  )

  it.effect('draws nothing for a thread that works in the project', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', where: null }))
      s.expect(Locator.attr('data-workspace-chip', 'none')).toExist()
      const place = yield* HtmlScene.make(WorkspacePlaceNoDeps, {})
      place.resolve(Load, Message.Loaded({ thread: 't1', where: null }))
      place.expect(Locator.attr('data-workspace-place', 'none')).toExist()
      assert.isTrue(true)
    }),
  )
})

/**
 * VISION 5.18, dshfiles' turn-end land offer (`jj-integration` `LandPreview`): the newest finished turn ends with what it
 * left to land and the header's Land, one press from the answer just read. Same state, commands and question as the
 * header button: one landing path.
 */
describe('Land at the end of the turn', () => {
  const offer = Locator.attr('data-turn-land', 'offer')
  const turnLand = Locator.attr('data-turn-land-button', '2')

  it.effect('says what the turn left to land, and its Land asks the header question before it integrates', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TurnLandNoDeps, {})
      s.resolve(Load, loaded())
      s.expect(offer).toExist()
      s.expect(Locator.attr('data-turn-land-summary', '')).toHaveText('2 revisions to land into main')
      s.expect(turnLand).toHaveAttribute('aria-label', 'Land 2 revisions into main')
      s.click(turnLand).expectExact(landAsk)
      s.resolve(AskConfirm, Message.Confirmed()).expectExact(Land.make({ thread: 't1' }))
      s.expect(turnLand).toHaveAttribute('aria-busy', 'true')
      s.resolve(Land, Message.Landed({ base: 'main', revisions: ['k1', 'k2'], conflicts: [], baseAdvanced: true, upToDate: false, note: null })).expectExact(
        Load.make(),
      )
      s.resolve(Load, loaded({ ahead: 0, revisions: [] }))
      // Landed: the offer gives way to what happened, the way dshfiles leaves its integrated marker after the turn.
      s.expect(offer).toBeAbsent()
      s.expect(Locator.attr('data-turn-land', 'landed')).toHaveText('Landed 2 revisions into main')
    }),
  )

  it.effect('opens the revisions it would land in place', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TurnLandNoDeps, {})
      s.resolve(Load, loaded())
      s.expect(Locator.attr('data-turn-land-revision')).toBeAbsent()
      s.click(Locator.attr('data-turn-land-summary', ''))
      s.expect(Locator.attr('data-turn-land-revision', 'k2')).toHaveText('k2fix: the flaky test')
    }),
  )

  it.effect('a conflict stays in sight under the offer with its next step', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TurnLandNoDeps, {})
      s.resolve(Load, loaded())
      s.click(turnLand).expectExact(landAsk)
      s.resolve(AskConfirm, Message.Confirmed()).expectExact(Land.make({ thread: 't1' }))
      s.resolve(Land, Message.Landed({ base: 'main', revisions: ['k1', 'k2'], conflicts: ['k1'], baseAdvanced: false, upToDate: false, note: null }))
      s.resolve(Load, loaded())
      s.expect(Locator.attr('data-turn-land-error', '')).toHaveText('1 conflicted revision against main: resolve them, then Land again.')
    }),
  )

  it.effect('draws nothing when the turn left nothing to land, or the thread has no workspace', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TurnLandNoDeps, {})
      s.resolve(Load, loaded({ ahead: 0, revisions: [] }))
      s.expect(Locator.attr('data-turn-land', 'none')).toExist()
      const none = yield* HtmlScene.make(TurnLandNoDeps, {})
      none.resolve(Load, Message.Loaded({ thread: 't1', where: null }))
      none.expect(Locator.attr('data-turn-land', 'none')).toExist()
    }),
  )
})
