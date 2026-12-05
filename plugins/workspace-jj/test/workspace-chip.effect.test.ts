// @vitest-environment happy-dom
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { AskConfirm, Land, Load, Message, WorkspaceChipNoDeps } from '../src/ui/workspace-chip.ts'

/**
 * DSH's workspace chip in the thread's top bar (owner round 4, r4-img8): where the thread works, and its history. And,
 * since owner r19 item 3, the Land button beside it: the revisions above the base, and the write that lands them behind
 * the same confirmation the Workspaces panel asks (its body lists what lands, and says nothing is pushed).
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

const chip = Locator.attr('id', 'workspace-chip')
const land = Locator.attr('data-land', '2')

/** The question the Land button asks: what the person reads before anything moves. */
const landAsk = AskConfirm.make({
  title: 'Land 2 revisions into main?',
  body: 'feat: the app is ready\nfix: the flaky test\n\nRebases onto main, then moves it. Nothing is pushed.',
  confirmLabel: 'Land',
})

describe('the workspace chip', () => {
  it.effect('names the workspace, its distance from the base, and the revisions to land beside it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded())
      s.expect(chip).toHaveAttribute('aria-label', 'Own workspace thread-t1, 2 ahead of main')
      // The chip itself says where the thread is; the count and its verb are the Land button beside it.
      s.expect(chip).toHaveText('Own workspace')
      s.expect(land).toHaveText('2 to land')
      s.expect(land).toHaveAttribute('aria-label', 'Land 2 revisions into main')
      s.childEmit(Menu, 'workspace-menu', MenuEvents.Picked({ value: 'history' })).emitted(
        IslandEvents.OpenPanel({ kind: 'vcs-history', params: { threadId: 't1' } }),
      )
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
      s.expect(chip).toHaveAttribute('aria-label', 'Own workspace thread-t1, on main')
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

  it.effect("the menu's Land row asks the same question, so a folded bar and a keyboard reach it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded())
      s.childEmit(Menu, 'workspace-menu', MenuEvents.Picked({ value: 'land' })).expectExact(landAsk)
      s.resolve(AskConfirm, Message.Cancelled()).expectNone()
    }),
  )

  it.effect('says nothing to land when the workspace sits on its base', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, loaded({ ahead: 0, revisions: [] }))
      s.expect(chip).toHaveText('Own workspace')
      s.expect(chip).toHaveAttribute('aria-label', 'Own workspace thread-t1, on main')
      s.expect(Locator.attr('data-land')).toBeAbsent()
    }),
  )

  it.effect('draws nothing for a thread that works in the project', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', where: null }))
      s.expect(Locator.attr('data-workspace-chip', 'none')).toExist()
      s.expect(chip).toBeAbsent()
      assert.isTrue(true)
    }),
  )
})
