// @vitest-environment happy-dom
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { Load, LoadRoutes, Message, RouteChipNoDeps } from '../src/ui/route-chip.ts'

/**
 * The thread header's account, model and effort (owner rounds 8 and 11), and the list of every route the thread used.
 * The wide list is the kit's Menu, a child a scene does not run: `childEmit` stands in for its open and its pick; the
 * browser test (`apps/web/test/route-chip.system.test.ts`) presses the real menu.
 */
const vibe = { model: 'vibe/deepseek-v4-1-flash', provider: 'vibe', effort: 'high', account: 'Mistral Vibe 1', accountId: 'vibe-1' }

const opened = MenuEvents.RequestedOpen({ reason: 'trigger-press', triggerId: 'route-chip' })
const picked = (index: number) => MenuEvents.Picked({ value: String(index) })

const routes = Message.RoutesLoaded({
  rows: [
    {
      accountId: 'vibe-1',
      account: 'Mistral Vibe 1',
      provider: 'vibe',
      model: 'vibe/deepseek-v4-1-flash',
      effort: 'high',
      firstAt: 2_000,
      lastAt: 9_000,
      turns: 3,
      calls: 7,
    },
    {
      accountId: 'claude-work',
      account: 'Claude Work',
      provider: 'anthropic',
      model: 'anthropic/claude-opus-5-5',
      effort: null,
      firstAt: 1_000,
      lastAt: 1_500,
      turns: 1,
      calls: 1,
    },
  ],
})

describe('the route chip', () => {
  it.effect('names the account, the model and the effort the thread runs on', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', route: vibe }))
      s.expect(Locator.attr('data-route-chip', 'vibe/deepseek-v4-1-flash')).toHaveText('Mistral Vibe 1 · deepseek-v4-1-flash · high')
      s.expect(Locator.attr('data-route-chip', 'vibe/deepseek-v4-1-flash')).toHaveAttribute(
        'aria-label',
        'Runs on vibe/deepseek-v4-1-flash with Mistral Vibe 1 at high effort',
      )
    }),
  )

  it.effect('names the model alone without a routed account or an effort', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(
        Load,
        Message.Loaded({ thread: 't1', route: { model: 'scripted/default', provider: 'scripted', effort: null, account: null, accountId: null } }),
      )
      s.expect(Locator.attr('data-route-chip', 'scripted/default')).toHaveAttribute('aria-label', 'Runs on scripted/default')
      s.expect(Locator.attr('data-route-chip', 'scripted/default')).toHaveText(/default$/u)
    }),
  )

  it.effect('a press lists every route the thread used, the current one first, and a row opens the AI accounts panel on its account', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', route: vibe }))
        .childEmit(Menu, 'route-menu', opened)
        .resolve(LoadRoutes, routes)
      s.expect(Locator.attr('data-route-row', '0')).toHaveAttribute('data-current', 'true')
      s.expect(Locator.attr('data-route-row', '0')).toHaveText(/Mistral Vibe 1 · deepseek-v4-1-flash · high3 turns · .*Now$/u)
      s.expect(Locator.attr('data-route-row', '0')).toHaveText(/3 turns/u)
      s.expect(Locator.attr('data-route-row', '1')).toHaveAttribute('data-current', 'false')
      s.expect(Locator.attr('data-route-row', '1')).toHaveText(/Claude Work · claude-opus-5-51 turn · /u)
      s.childEmit(Menu, 'route-menu', picked(1)).emitted(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: { account: 'claude-work' } }))
    }),
  )

  it.effect('a current route recorded without an account opens the panel on the routed account, else on the first account', () =>
    Effect.gen(function* () {
      const scripted = {
        accountId: null,
        account: null,
        provider: 'scripted',
        model: 'scripted/default',
        effort: null,
        firstAt: 1,
        lastAt: 2,
        turns: null,
        calls: 2,
      }
      const routed = yield* HtmlScene.make(RouteChipNoDeps, {})
      routed
        .resolve(Load, Message.Loaded({ thread: 't1', route: { ...vibe, model: 'scripted/default', provider: 'scripted', effort: null } }))
        .childEmit(Menu, 'route-menu', opened)
        .resolve(LoadRoutes, Message.RoutesLoaded({ rows: [scripted] }))
      routed.expect(Locator.attr('data-route-row', '0')).toHaveText(/Mistral Vibe 1 · default2 calls · .*Now$/u)
      routed.childEmit(Menu, 'route-menu', picked(0)).emitted(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: { account: 'vibe-1' } }))

      const bare = yield* HtmlScene.make(RouteChipNoDeps, {})
      bare
        .resolve(
          Load,
          Message.Loaded({ thread: 't1', route: { model: 'scripted/default', provider: 'scripted', effort: null, account: null, accountId: null } }),
        )
        .childEmit(Menu, 'route-menu', opened)
        .resolve(LoadRoutes, Message.RoutesLoaded({ rows: [scripted] }))
        .childEmit(Menu, 'route-menu', picked(0))
        .emitted(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: {} }))
    }),
  )

  it.effect('a failed read says so in the list and how to retry', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', route: vibe }))
        .childEmit(Menu, 'route-menu', opened)
        .resolve(LoadRoutes, Message.RoutesFailed({ message: 'The thread’s routes could not be read (locked). Open the list again to retry.' }))
      s.expect(Locator.attr('role', 'alert')).toHaveText(/Open the list again to retry\.$/u)
    }),
  )

  it.effect('a phone opens the routes as a sheet from the mark-only chip, and Escape closes it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', route: vibe }))
        .click(Locator.attr('data-route-sheet-trigger', ''))
        .resolve(LoadRoutes, routes)
      s.expect(Locator.attr('data-route-sheet', '')).toExist()
      s.expect(Locator.attr('data-route-sheet', '')).toHaveAttribute('role', 'dialog')
      s.click(Locator.attr('data-route-sheet-row', '1')).emitted(IslandEvents.OpenPanel({ kind: 'ai-accounts', params: { account: 'claude-work' } }))
      s.expect(Locator.attr('data-route-sheet', '')).toBeAbsent()
      s.click(Locator.attr('data-route-sheet-trigger', '')).resolve(LoadRoutes, routes)
      s.fireDocument('keydown', { key: 'Escape' })
      s.expect(Locator.attr('data-route-sheet', '')).toBeAbsent()
    }),
  )

  it.effect('draws nothing before the first answer', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RouteChipNoDeps, {})
      s.resolve(Load, Message.Loaded({ thread: 't1', route: null }))
      s.expect(Locator.attr('data-route-chip', 'none')).toExist()
    }),
  )
})
