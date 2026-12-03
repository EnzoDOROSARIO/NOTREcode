// @vitest-environment happy-dom
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { Load, Message, WorkspaceChipNoDeps } from '../src/ui/workspace-chip.ts'

/** DSH's workspace chip in the thread's top bar (owner round 4, r4-img8): where the thread works, and its history. */
describe('the workspace chip', () => {
  it.effect('names the workspace and its distance from the base, and opens its history', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', where: { name: 'thread-t1', base: 'main', ahead: 2, vcs: 'jj' } }))
      s.expect(Locator.attr('id', 'workspace-chip')).toHaveAttribute('aria-label', 'Own workspace thread-t1, 2 ahead of main')
      s.expect(Locator.attr('id', 'workspace-chip')).toHaveText('Own workspace⌄')
      s.childEmit(Menu, 'workspace-menu', MenuEvents.Picked({ value: 'history' })).emitted(
        IslandEvents.OpenPanel({ kind: 'vcs-history', params: { threadId: 't1' } }),
      )
    }),
  )

  it.effect('draws nothing for a thread that works in the project', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkspaceChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', where: null }))
      s.expect(Locator.attr('data-workspace-chip', 'none')).toExist()
      s.expect(Locator.attr('id', 'workspace-chip')).toBeAbsent()
    }),
  )
})
