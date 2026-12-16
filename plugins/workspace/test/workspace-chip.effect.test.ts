// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import { AskConfirm, Land, Load, Message, TurnLandNoDeps, WorkspaceChipNoDeps } from '../src/ui/workspace-chip.ts'

/**
 * Owner rounds 38 and 44: the header keeps only Land, while there are revisions to land, behind the same confirmation the
 * Workspaces panel asks (its body lists what lands, names the workspace and says nothing is pushed); where the thread
 * works is the context column's to say.
 */

const revisions = [
  { changeId: 'k1', description: 'feat: the app is ready' },
  { changeId: 'k2', description: 'fix: the flaky test\nsecond line, not in the confirmation' },
]

const where = (
  over: Partial<{
    name: string
    base: string
    ahead: number
    vcs: string
    revisions: ReadonlyArray<{ changeId: string; description: string; stats?: { files: number; additions: number; deletions: number } }>
  }> = {},
) => ({
  name: 'thread-t1',
  base: 'main',
  ahead: 2,
  vcs: 'jj',
  revisions,
  ...over,
})

const loaded = (over: Parameters<typeof where>[0] = {}) => Message.Loaded({ thread: 't1', where: where(over) })

const land = Locator.attr('data-land', '2')

/** The question the Land button asks: what the person reads before anything moves. */
const landAsk = AskConfirm.make({
  title: 'Land 2 revisions into main?',
  body: "feat: the app is ready\nfix: the flaky test\n\nFrom this thread's own workspace (jj). Rebases onto main, then moves it. Nothing is pushed.",
  confirmLabel: 'Land',
})

describe('the header Land', () => {
  it.effect('the header draws only Land, with the revisions to land', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded())
      s.expect(land).toHaveText('2 to land')
      s.expect(land).toHaveAttribute('aria-label', 'Land 2 revisions into main')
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

  it.effect('says nothing to land when the workspace sits on its base: the header draws nothing at all', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded({ ahead: 0, revisions: [] }))
      s.expect(Locator.attr('data-land')).toBeAbsent()
      s.expect(Locator.attr('data-workspace-chip', 'landed')).toExist()
    }),
  )

  it.effect('draws nothing for a thread that works in the project', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', where: null }))
      s.expect(Locator.attr('data-workspace-chip', 'none')).toExist()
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

  it.effect('shows each revision’s diff stat and opens that revision’s diff in Review from its change id', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TurnLandNoDeps, {})
      s.resolve(
        Load,
        loaded({
          revisions: [{ changeId: 'k2', description: 'fix: the flaky test', stats: { files: 2, additions: 120, deletions: 5 } }, ...revisions.slice(0, 1)],
        }),
      )
      s.click(Locator.attr('data-turn-land-summary', ''))
      s.expect(Locator.inside(Locator.attr('data-turn-land-revision', 'k2'), Locator.attr('data-turn-land-stats', ''))).toHaveText('2 files · +120 −5')
      s.click(Locator.attr('data-turn-land-change', 'k2')).emitted(IslandEvents.OpenPanel({ kind: 'review', params: { threadId: 't1', revision: 'k2' } }))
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
