// @vitest-environment happy-dom
import { assert, afterEach, describe, it, vi } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { browserStore, LayoutStore } from '@maocode/docklayout'
import { Effect, Layer, Stream } from 'effect'
import type { EntryWithoutKeepAlive } from 'foldkit/subscription'
import { App, threadsApplication, type ShellMessage, type ShellModel } from '../src/web/main.ts'
import { threadOf } from '../src/web/layout.ts'
import { Message as SettingsSectionsMessage } from '../src/web/views/settings-sections.ts'
import { LoadThreadsPage, ReadClock, SearchThreads, ThreadListMessage, ThreadListNoDeps } from '../src/web/views/thread-list-component.ts'
import { pageUrl } from './fixtures/url.ts'

/**
 * The phone's hardware Back and Forward buttons, both halves: the page *writes* one history entry per place the person
 * opens, closes or switches to — a thread, a tab, a Settings section — and *follows* the entry the browser lands on, so
 * Back returns to the view the person was on instead of leaving the app. Each case asserts both: the address bar where
 * the place was made and the entry it added, then the view after `history.back()`. A place that never pushed would leave
 * Back nothing to return to, and an entry nobody returns to is no place at all.
 *
 * The page is driven whole: its real update, the real Commands that update issues, the real subscription that writes the
 * address bar (`placeUrl`, evaluated here as the runtime evaluates it), and the real layout store a page without a kernel
 * keeps (`browserStore`). Back and Forward are the browser's own (`history.back()`, `history.forward()`, which happy-dom
 * moves synchronously) plus the message Foldkit's popstate listener sends (`ChangedUrl`). No timer, no sleep, no stand-in
 * for a behaviour under test.
 */

/** The layout store a page without a kernel keeps: the real one, over this environment's `localStorage`. */
const layoutKey = 'maocode.layout.back-test'
const store = Layer.succeed(LayoutStore, browserStore({ key: layoutKey, storage: globalThis.localStorage }))

const subscriptions = threadsApplication.subscriptions

afterEach(() => {
  vi.useRealTimers()
  globalThis.localStorage.removeItem(layoutKey)
})

/** The page's address bar, as the page reads and writes it. */
const search = (): string => globalThis.location.search

/**
 * The entries this browser holds. Read where the page is at the end of its history (every place it made, no step
 * backwards): there a `push` is exactly one more and a `replace` is none. After a `Back`, happy-dom's own `replaceState`
 * drops the entries ahead — a browser keeps them — so what a step back costs is asserted through the view it shows
 * rather than through this count.
 */
const entries = (): number => globalThis.history.length

/** The first entry of this browser's history, the page it booted on: each case starts there, on the bare page. */
const fresh = (): void => {
  globalThis.history.go(-(entries() - 1))
  globalThis.history.replaceState(null, '', '/')
}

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

/**
 * The address bar written for the place the model holds: the page's own subscription, run as the runtime runs it.
 * SAFETY: `main.ts` declares this entry without `keepAliveEquivalence`, so its stream takes the dependencies alone, and
 * its write is an `Effect.sync` that needs no service to run.
 */
const written = subscriptions['placeUrl'] as EntryWithoutKeepAlive<ShellModel, ShellMessage, unknown, never> | undefined
if (written === undefined) throw new Error('the page writes its place through one subscription: placeUrl in main.ts')
const writePlace = (model: ShellModel): Effect.Effect<void, never, never> => Stream.runDrain(written.dependenciesToStream(written.modelToDependencies(model)))

/** One step the page takes: the Messages it applies, then the address bar it writes for where they left it. */
const step = (model: ShellModel, message: ShellMessage): Effect.Effect<ShellModel, never, never> =>
  settle(model, message).pipe(Effect.flatMap(next => Effect.as(writePlace(next), next)))

/** The browser's Back: the address bar moves to the entry before this one, and the page is handed the URL it names. */
const pressBack = (model: ShellModel): Effect.Effect<ShellModel, never, never> =>
  Effect.gen(function* () {
    globalThis.history.back()
    return yield* step(model, App.Message.ChangedUrl({ search: search().replace(/^\?/u, '') }))
  })

/** The browser's Forward: the entry after this one, handed to the page the same way. */
const pressForward = (model: ShellModel): Effect.Effect<ShellModel, never, never> =>
  Effect.gen(function* () {
    globalThis.history.forward()
    return yield* step(model, App.Message.ChangedUrl({ search: search().replace(/^\?/u, '') }))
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

/** The page a phone boots: connected, its saved layout restored (there is none), phone-sized. */
const booted = (): Effect.Effect<ShellModel, never, never> =>
  settle(threadsApplication.init(pageUrl()).model, App.Message.ReceivedStatus({ status: 'connected' })).pipe(
    Effect.flatMap(model => settle(model, App.Message.GotPanelsMessage({ message: { _tag: 'Restored', document: null, notice: '' } }))),
    Effect.flatMap(model => settle(model, App.Message.GotPanelsMessage({ message: { _tag: 'ChangedViewport', phone: true } }))),
    Effect.flatMap(model => Effect.as(writePlace(model), model)),
  )

/** Thread `tA` open in the first thread tab: the place the page shows before a case opens another. */
const withThreadA = (): Effect.Effect<ShellModel, never, never> =>
  booted().pipe(
    Effect.flatMap(model => step(model, App.Message.RequestedThreadPanel({ request: { threadId: 'tA', title: 'A', newTab: false, panel: 'p1' } }))),
    Effect.flatMap(model => step(model, App.Message.SyncedThreadPanels())),
  )

/** Thread `tB` opened beside `tA`, from the page `tA` left: the second place. */
const openSecondThread = (model: ShellModel): Effect.Effect<ShellModel, never, never> =>
  step(model, App.Message.RequestedThreadPanel({ request: { threadId: 'tB', title: 'B', newTab: true, panel: '' } })).pipe(
    Effect.flatMap(next => step(next, App.Message.SyncedThreadPanels())),
  )

describe('the phone writes one entry per place, and Back returns to it', () => {
  it.effect('opening a thread from another writes one entry naming it, and Back shows the thread before it', () =>
    Effect.gen(function* () {
      fresh()
      const first = yield* withThreadA()
      assert.strictEqual(
        search(),
        '?panel=p1&view=thread&thread=tA',
        'opening a thread names it in the address bar, with the kind a link from another device lands on',
      )
      const mark = entries()

      const second = yield* openSecondThread(first)
      assert.strictEqual(entries(), mark + 1, 'a second thread is exactly one more entry')
      assert.include(search(), 'thread=tB', 'naming the thread it opened')
      const panelB = shownPanel(second)?.id
      assert.isDefined(panelB, 'and its own tab')

      const back = yield* pressBack(second)
      assert.strictEqual(shownThread(back), 'tA', 'Back shows the thread that was open before it')
      assert.strictEqual(shownPanel(back)?.id, 'p1', 'in the tab it was in')

      const forward = yield* pressForward(back)
      assert.strictEqual(shownThread(forward), 'tB', 'Forward returns to the thread the page was on')
      assert.strictEqual(shownPanel(forward)?.id, panelB, 'in its own tab')
    }),
  )

  it.effect('closing the shown tab writes one entry naming the tab shown next, and Back shows the closed tab again', () =>
    Effect.gen(function* () {
      fresh()
      const opened = yield* openSecondThread(yield* withThreadA())
      const panelB = shownPanel(opened)?.id ?? ''
      const mark = entries()

      // The close button on the tab: on a phone, closing the shown tab goes to the one shown before it.
      const closed = yield* step(opened, App.Message.GotPanelsMessage({ message: { _tag: 'ClosedTab', panel: panelB } }))
      assert.isUndefined(closed.panels.layout.panels[panelB], 'the tab is gone')
      assert.strictEqual(entries(), mark + 1, 'closing the shown tab is exactly one more entry')
      assert.strictEqual(search(), '?panel=p1&view=thread&thread=tA', 'naming the tab now shown')

      const back = yield* pressBack(closed)
      assert.strictEqual(shownThread(back), 'tB', 'Back shows the closed tab again')
    }),
  )

  it.effect('a tab that is not a thread, and a Settings section, are one entry each', () =>
    Effect.gen(function* () {
      fresh()
      const thread = yield* withThreadA()
      let mark = entries()

      // The person clicks the Usage tab: a place, though it shows no thread.
      const usage = yield* step(thread, App.Message.GotPanelsMessage({ message: { _tag: 'ActivatedTab', panel: 'p3' } }))
      assert.strictEqual(search(), '?panel=p3&view=usage', 'the Usage tab is in the address bar, with its kind')
      assert.strictEqual(entries(), mark + 1, 'and is exactly one entry')

      // Then the Traces tab: another place, even though neither shows a thread.
      mark = entries()
      const traces = yield* step(usage, App.Message.GotPanelsMessage({ message: { _tag: 'ActivatedTab', panel: 'p4' } }))
      assert.strictEqual(entries(), mark + 1, 'switching between two tabs is one entry too')

      const back = yield* pressBack(traces)
      assert.strictEqual(shownPanel(back)?.id, 'p3', 'Back shows the Usage tab again')
      const forward = yield* pressForward(back)
      assert.strictEqual(shownPanel(forward)?.id, 'p4', 'Forward shows the Traces tab again')

      // Settings as its tab, then a section: one entry each, never two for the tab beside one for its section.
      mark = entries()
      const settings = yield* step(forward, App.Message.OpenedSettingsTab())
      assert.strictEqual(entries(), mark + 1, 'opening the Settings tab is exactly one entry')
      assert.include(search(), 'settings=general', 'naming the section it opens on')

      mark = entries()
      const section = yield* step(settings, App.Message.GotSettingsSectionsMessage({ message: SettingsSectionsMessage.Opened({ value: 'usage', push: true }) }))
      assert.strictEqual(section.settingsTab, 'usage', 'the section the person opened')
      assert.strictEqual(entries(), mark + 1, 'a Settings section is exactly one entry')
      assert.include(search(), 'settings=usage', 'naming it')

      const sectionBack = yield* pressBack(section)
      assert.strictEqual(sectionBack.settingsTab, 'general', 'Back shows the section before it')
    }),
  )

  it.effect('Back onto a tab this device has since closed refines that entry to the tab it shows instead', () =>
    Effect.gen(function* () {
      fresh()
      const opened = yield* openSecondThread(yield* withThreadA())
      const panelB = shownPanel(opened)?.id ?? ''
      const closed = yield* step(opened, App.Message.GotPanelsMessage({ message: { _tag: 'ClosedTab', panel: panelB } }))

      // The entry the browser goes back to names the closed tab: the layout mints the id it shows that thread in now, so
      // the address bar refines the entry the browser moved to. A push here would bury the entry the next Back wants.
      const back = yield* pressBack(closed)
      assert.strictEqual(shownThread(back), 'tB', 'the closed tab view is back')
      assert.include(search(), 'thread=tB', 'the address bar names the thread it shows')
      assert.notInclude(search(), `panel=${panelB}`, 'in the tab the page minted for it, not the one that is gone')
    }),
  )

  it.effect('a link from another device lands on the kind of panel it names, since that device minted the id', () =>
    Effect.gen(function* () {
      fresh()
      const page = yield* booted()
      const mark = entries()
      // A link a desktop wrote, opened here: `p9` is a panel id this device never minted, and `view` is the tab to land
      // on instead. The browser landed on that URL, so the page catches up with it rather than making a place.
      globalThis.history.replaceState(null, '', '/?panel=p9&view=usage')
      const landed = yield* step(page, App.Message.ChangedUrl({ search: 'panel=p9&view=usage' }))
      assert.strictEqual(shownPanel(landed)?.kind, 'usage', 'the tab of the kind the link names is shown')
      assert.strictEqual(shownPanel(landed)?.id, 'p3', 'the layout’s own tab of that kind')
      assert.include(search(), 'panel=p3', 'the address bar names the tab this device shows')
      assert.strictEqual(entries(), mark, 'a link is not a step of its own: the entry it landed on is refined')

      // A kind no panel of this layout has: the view stays where it is instead of half-applying the link.
      const elsewhere = yield* booted()
      globalThis.history.replaceState(null, '', '/?panel=p9&view=nope')
      const unchanged = yield* step(elsewhere, App.Message.ChangedUrl({ search: 'panel=p9&view=nope' }))
      assert.strictEqual(shownPanel(unchanged)?.id, shownPanel(elsewhere)?.id, 'no panel of that kind, so no move')
    }),
  )
})

describe('the thread list: a keystroke refines the entry it types into, a sort is a place', () => {
  it.effect('typing the search adds no entry, and a sort toggle adds one', () =>
    Effect.gen(function* () {
      fresh()
      const list = yield* Story.make(ThreadListNoDeps, {})
      list.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [], next: null, append: false }))
      list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
      list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
      const mark = entries()

      // A keystroke is not a place: it refines the entry the page is on, so a search does not fill the history with its
      // own letters and Back still leaves the list in one step.
      vi.useFakeTimers()
      list.send(ThreadListMessage.TypedQuery({ value: 'release notes' }))
      vi.advanceTimersByTime(400)
      list.resolve(SearchThreads, ThreadListMessage.FoundHits({ hits: [] }))
      assert.include(search(), 'q=release+notes', 'the search is in the address bar')
      assert.strictEqual(entries(), mark, 'and typing added no entry')

      // A sort is a view of the list the person chose: `VISION.md` §10.22 promises sort and filter walk with Back and
      // Forward, and `url-restore.system.test.ts` drives that in a browser, so a sort toggle is one entry.
      list.send(ThreadListMessage.ChoseSort({ sort: 'title' }))
      assert.include(search(), 'sort=title', 'the sort is in the address bar')
      assert.strictEqual(entries(), mark + 1, 'and the sort is one entry')
    }),
  )
})
