// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { LauncherMessage, LauncherNoDeps, LoadViews } from '../src/ui/launcher.ts'

const views = [
  { kind: 'thread', title: 'New thread', description: 'A conversation with an agent.', icon: null },
  { kind: 'usage', title: 'Usage', description: 'Tokens and cost by model, account and thread.', icon: null },
  { kind: 'vcs-history', title: 'Version control', description: null, icon: null },
]

/** The new tab's launcher (owner round 8, item 6). */
describe('the launcher', () => {
  it.effect('lists the views with their line, filters them by the search, and a pick opens the view in its place', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LauncherNoDeps, {})
      s.resolve(LoadViews, LauncherMessage.Loaded({ views }))
      s.expect(Locator.attr('data-launcher-views', '3')).toExist()
      s.expect(Locator.attr('data-launcher-view', 'usage')).toHaveText(/Tokens and cost/)
      s.type(Locator.attr('data-launcher-search'), 'version')
      s.expect(Locator.attr('data-launcher-views', '1')).toExist()
      s.click(Locator.attr('data-launcher-view', 'vcs-history'))
      s.emitted(IslandEvents.OpenPanel({ kind: 'vcs-history', params: {}, replace: true }))
    }),
  )

  it.effect('an Enter typed before the list arrives opens the first match once it does', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LauncherNoDeps, {})
      s.keepPending(LoadViews)
      s.type(Locator.attr('data-launcher-search'), 'usage')
      s.keydown(Locator.attr('data-launcher-search'), 'Enter')
      s.resolve(LoadViews, LauncherMessage.Loaded({ views }))
      s.emitted(IslandEvents.OpenPanel({ kind: 'usage', params: {}, replace: true }))
    }),
  )

  it.effect('Enter opens the first view the search keeps; a search that keeps none says so', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LauncherNoDeps, {})
      s.resolve(LoadViews, LauncherMessage.Loaded({ views }))
      s.type(Locator.attr('data-launcher-search'), 'zzz')
      s.expect(Locator.attr('data-launcher-empty')).toHaveText('No view matches the search')
      s.type(Locator.attr('data-launcher-search'), 'thread')
      s.keydown(Locator.attr('data-launcher-search'), 'Enter')
      s.emitted(IslandEvents.OpenPanel({ kind: 'thread', params: {}, replace: true }))
    }),
  )
})
