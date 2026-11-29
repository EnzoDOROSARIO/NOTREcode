// @vitest-environment happy-dom
import { assert, afterEach, describe, it } from '@effect/vitest'
import { browserStore, LayoutStore } from '@maocode/docklayout'
import { Effect, Layer } from 'effect'
import { App, threadsApplication, type ShellMessage, type ShellModel } from '../src/web/main.ts'
import { threadOf } from '../src/web/layout.ts'
import { Message as SettingsSectionsMessage } from '../src/web/views/settings-sections.ts'
import { pageUrl } from './fixtures/url.ts'

/**
 * The hardware Back and Forward buttons are the routing Messages the browser sends the page (`ChangedUrl` for a URL it
 * lands on): the page follows the address bar, so Back returns to the view the person was on — the thread they left,
 * the tab they closed, the Settings section before this one — instead of leaving the app.
 *
 * The shell is driven whole: its real update, the real Commands its update issues and the layout store a page without a
 * kernel keeps (`browserStore`), so a place is the place the page makes, not one the test writes into the Model. No
 * subscriptions run, so nothing here depends on a timer or on the browser's history: each case names the URL entry the
 * person went back from, which is the URL `PageUrl` wrote for that view.
 */

/** The layout store a page without a kernel keeps: the real one, over this environment's `localStorage`. */
const layoutKey = 'maocode.layout.back-test'
const store = Layer.succeed(LayoutStore, browserStore({ key: layoutKey, storage: globalThis.localStorage }))

afterEach(() => {
  globalThis.localStorage.removeItem(layoutKey)
})

/**
 * One Message and everything the shell does with it: the update, each Command's own Effect, and the Messages those
 * produce, until nothing is left. The page's chunk loaders (`LoadContext`) want the kernel connection, which no place
 * here reaches, so they are the one thing left out.
 */
const settle = (model: ShellModel, message: ShellMessage): Effect.Effect<ShellModel, never, never> =>
  Effect.gen(function* () {
    let current = model
    const pending: Array<ShellMessage> = [message]
    // The array is the queue: a Command's own Message joins it and is applied in turn, as the runtime does.
    for (const next of pending) {
      const applied = threadsApplication.update(current, next)
      current = applied.model
      for (const command of applied.commands ?? []) {
        if (command.name === 'LoadContext') continue
        // SAFETY: every other Command these places issue is the layout's own, which needs the store provided here alone.
        const exit = yield* Effect.exit(Effect.provide(command.effect as Effect.Effect<ShellMessage, never, never>, store))
        assert.isTrue(exit._tag === 'Success', `${command.name} ran`)
        if (exit._tag === 'Success') pending.push(exit.value)
      }
    }
    return current
  })

/** The panel the page shows: the focused group's active tab. */
const shownPanel = (model: ShellModel) => {
  const group = model.panels.layout.groups[model.panels.layout.active ?? '']
  return group === undefined ? undefined : model.panels.layout.panels[group.active]
}

/** The thread the page shows, `''` for the new-thread page, read the way the URL is written (a panel's own view first). */
const shownThread = (model: ShellModel) => {
  const panel = shownPanel(model)
  return panel === undefined ? '' : (model.threads[panel.id]?.threadView.threadId ?? '') || threadOf(panel)
}

/** The page a phone boots: connected, with thread `tA` open in the first thread tab. */
const withThreadA = (): Effect.Effect<ShellModel, never, never> =>
  settle(threadsApplication.init(pageUrl()).model, App.Message.ReceivedStatus({ status: 'connected' })).pipe(
    Effect.flatMap(model => settle(model, App.Message.GotPanelsMessage({ message: { _tag: 'ChangedViewport', phone: true } }))),
    Effect.flatMap(model => settle(model, App.Message.RequestedThreadPanel({ request: { threadId: 'tA', title: 'A', newTab: false, panel: 'p1' } }))),
    Effect.flatMap(model => settle(model, App.Message.SyncedThreadPanels())),
  )

/** The thread a second tab shows, as `tB` opened beside `tA` leaves it. */
const withSecondThread = (): Effect.Effect<ShellModel, never, never> =>
  withThreadA().pipe(
    Effect.flatMap(model => settle(model, App.Message.RequestedThreadPanel({ request: { threadId: 'tB', title: 'B', newTab: true, panel: '' } }))),
    Effect.flatMap(model => settle(model, App.Message.SyncedThreadPanels())),
  )

describe("the phone's hardware Back walks the page's places", () => {
  it.effect('Back to the thread that was open before this one, and Forward to this one again', () =>
    Effect.gen(function* () {
      const opened = yield* withSecondThread()
      assert.strictEqual(shownThread(opened), 'tB', 'the second thread is what the page shows')
      const panelB = shownPanel(opened)?.id
      assert.isDefined(panelB, 'and it has a tab')

      // Back: the browser lands on the URL that named thread A.
      const back = yield* settle(opened, App.Message.ChangedUrl({ search: 'thread=tA&panel=p1' }))
      assert.strictEqual(shownThread(back), 'tA', 'Back shows the thread that was open before it')
      assert.strictEqual(shownPanel(back)?.id, 'p1', 'in the tab it was in')
      assert.isDefined(back.panels.layout.panels[panelB ?? ''], 'and the tab it left is still there to go Forward to')

      // Forward: the URL names thread B again, and the page shows it without another click.
      const forward = yield* settle(back, App.Message.ChangedUrl({ search: `thread=tB&panel=${panelB ?? ''}` }))
      assert.strictEqual(shownThread(forward), 'tB', 'Forward returns to the thread the page was on')
      assert.strictEqual(shownPanel(forward)?.id, panelB, 'in its own tab')
    }),
  )

  it.effect('Back to a tab that was closed shows its view again', () =>
    Effect.gen(function* () {
      const opened = yield* withSecondThread()
      const panelB = shownPanel(opened)?.id ?? ''
      // The close button on the tab: on a phone, closing the shown tab goes to the one shown before it.
      const closed = yield* settle(opened, App.Message.GotPanelsMessage({ message: { _tag: 'ClosedTab', panel: panelB } }))
      assert.isUndefined(closed.panels.layout.panels[panelB], 'the tab is gone')
      assert.strictEqual(shownThread(closed), 'tA', 'the page shows the thread before it')

      // Back: the entry named the closed tab, and its view is what the page shows again.
      const back = yield* settle(closed, App.Message.ChangedUrl({ search: `thread=tB&panel=${panelB}` }))
      assert.strictEqual(shownThread(back), 'tB', 'Back restores the closed tab view')
    }),
  )

  it.effect('Back out of a Settings section shows the section before it, then the page before Settings', () =>
    Effect.gen(function* () {
      // Settings as its tab (\"Open as tab\"), then a section opened from its list: both are places the URL names.
      const settings = yield* settle(yield* withThreadA(), App.Message.OpenedSettingsTab())
      const usage = yield* settle(settings, App.Message.GotSettingsSectionsMessage({ message: SettingsSectionsMessage.Opened({ value: 'usage', push: true }) }))
      assert.strictEqual(usage.settingsTab, 'usage', 'the Settings section the person opened')
      const settingsPanel = Object.values(usage.panels.layout.panels).find(panel => panel.kind === 'settings')
      assert.isDefined(settingsPanel, 'Settings is a tab of the page')

      // Back: the URL names the section before this one.
      const back = yield* settle(usage, App.Message.ChangedUrl({ search: `thread=tA&panel=p1&settings=general` }))
      assert.strictEqual(back.settingsTab, 'general', 'Back shows the section before it')

      // Back again: the URL names no Settings, and the page shows the thread it named.
      const before = yield* settle(back, App.Message.ChangedUrl({ search: 'thread=tA&panel=p1' }))
      assert.strictEqual(shownThread(before), 'tA', 'the page before Settings')
      assert.strictEqual(shownPanel(before)?.id, 'p1', 'in the tab it came from')
    }),
  )

  it.effect('Forward onto a tab that is not a thread shows that tab, not a blank thread tab', () =>
    Effect.gen(function* () {
      const thread = yield* withThreadA()
      // The person clicks the Usage tab: the URL names the panel, and the thread it shows is no thread at all.
      const usage = yield* settle(thread, App.Message.GotPanelsMessage({ message: { _tag: 'ActivatedTab', panel: 'p3' } }))
      assert.strictEqual(shownPanel(usage)?.kind, 'usage', 'the Usage tab is what the page shows')
      const back = yield* settle(usage, App.Message.ChangedUrl({ search: 'thread=tA&panel=p1' }))
      assert.strictEqual(shownThread(back), 'tA', 'Back shows the thread again')

      const panels = Object.keys(thread.panels.layout.panels).length
      const forward = yield* settle(back, App.Message.ChangedUrl({ search: 'panel=p3' }))
      assert.strictEqual(shownPanel(forward)?.id, 'p3', 'Forward shows the tab the URL names')
      assert.strictEqual(Object.keys(forward.panels.layout.panels).length, panels, 'and opens no tab of its own')
    }),
  )
})
