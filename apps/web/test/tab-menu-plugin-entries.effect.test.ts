import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { type TabFacts, TabMenuView } from '../src/web/shell/tab-menu-view.ts'

/**
 * A plugin's page command that declares `menu: 'thread'` is an entry of a thread's ⋯ menu (rule 16: declared as data, no
 * plugin named in the shell), run with that thread's id: thread-notify's Subscriptions… is the first one.
 */

const facts = (over: Partial<TabFacts>): TabFacts => ({
  panel: 'p1',
  anchor: 'thread-menu',
  threadId: 't1',
  pinned: false,
  editable: true,
  othersClosable: false,
  rightClosable: false,
  place: 'main',
  maximized: false,
  pluginEntries: [{ command: 'page.threadnotify.subscriptions', label: 'Subscriptions…' }],
  ...over,
})

describe("a thread's ⋯ menu lists the plugins' thread entries", () => {
  it.effect('a declared entry is drawn under its title and runs its command with the thread', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TabMenuView, { facts: facts({}), submenu: '', header: false })
      s.expect(Locator.attr('data-tab-menu-item', 'plugin:page.threadnotify.subscriptions'))
        .toHaveText('Subscriptions…')
        .childEmit(Menu, 'tab-menu', MenuEvents.Picked({ value: 'plugin:page.threadnotify.subscriptions' }))
        .emitted({ _tag: 'Ran', command: { id: 'page.threadnotify.subscriptions', input: { threadId: 't1' } } })
    }),
  )

  it.effect('a tab that is not a thread lists none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TabMenuView, { facts: facts({ threadId: '', pluginEntries: [] }), submenu: '', header: false })
      s.expect(Locator.attr('data-tab-menu-item', 'plugin:page.threadnotify.subscriptions')).toBeAbsent()
    }),
  )
})
