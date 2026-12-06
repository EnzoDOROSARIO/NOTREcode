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
  copiable: false,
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

describe("a tab's menu offers Open another in a tab", () => {
  it.effect('for a view that may open twice, running page.tab.layout openCopy on the tab', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TabMenuView, { facts: facts({ threadId: '', pluginEntries: [], copiable: true }), submenu: '', header: false })
      s.expect(Locator.attr('data-tab-menu-item', 'layout:openCopy'))
        .toHaveText('Open another in a tab')
        .childEmit(Menu, 'tab-menu', MenuEvents.Picked({ value: 'layout:openCopy' }))
        .emitted({ _tag: 'Ran', command: { id: 'page.tab.layout', input: { panel: 'p1', action: 'openCopy' } } })
    }),
  )

  it.effect('never for a thread, which keeps one tab', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TabMenuView, { facts: facts({}), submenu: '', header: false })
      s.expect(Locator.attr('data-tab-menu-item', 'layout:openCopy')).toBeAbsent()
    }),
  )
})

/**
 * The lead's review of round 33 item 9 (VS Code's activity-bar Hide / Hide from activity bar): a rail item's menu names
 * both ways to hide, Collapse first (the column folds, its icon stays), then Remove from strip.
 */
describe("a rail item's menu offers Collapse and Remove from strip", () => {
  it.effect('Collapse folds its sidebar through page.sidebar.collapse; Remove from strip runs page.rail.hide', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TabMenuView, { facts: facts({ threadId: '', pluginEntries: [], place: 'right' }), submenu: '', header: false })
      s.expect(Locator.attr('data-tab-menu-item', 'rail:collapse'))
        .toHaveText('Collapse')
        .expect(Locator.attr('data-tab-menu-item', 'rail:hide'))
        .toHaveText('Remove from strip')
        .childEmit(Menu, 'tab-menu', MenuEvents.Picked({ value: 'rail:collapse' }))
        .emitted({ _tag: 'Ran', command: { id: 'page.sidebar.collapse', input: { side: 'right', collapsed: true } } })
        .childEmit(Menu, 'tab-menu', MenuEvents.Picked({ value: 'rail:hide' }))
        .emitted({ _tag: 'Ran', command: { id: 'page.rail.hide', input: { panel: 'p1', hidden: true } } })
    }),
  )
})
