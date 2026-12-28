import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { IslandEvents } from '@notrecode/web-plugin'
import { SeenView } from '@notrecode/web-plugin/reach-edge'
import type { IncomingRevision, InstalledChange } from '../src/contracts.ts'
import { AwaitPause, LoadChanges, LoadUpdate, MarkAll, SaveSeen, WhatsNewMessage, WhatsNewNoDeps, whatsNewUrl } from '../src/ui/whats-new.ts'
import { scratch, session } from './harness.ts'

/**
 * The What's new panel: the installed changes of `plugins.whatsNew` by day or week, and what a person saw for
 * `plugins.whatsNewAck`. The panel is a plugin-owned Effect UI island
 * (`ui-metadata.ts`), so the layout lists its kind and the page fetches `@notrecode/plugin-manager/ui/whats-new` when it is
 * drawn.
 */

/** Booting the runtime loads every built-in and writes a fresh home; the default 10 s is for a unit of code, not a boot. */
const boots = 30_000

const now = new Date(2026, 11, 27, 15).getTime()
const day = 86_400_000

const change = (id: string, area: string, daysAgo: number, unread = true): InstalledChange => ({
  id,
  text: `Change ${id}.`,
  area,
  at: now - daysAgo * day,
  unread,
})

const build = 'a'.repeat(40)

/** What `plugins.whatsNew` answers. */
const reported = (...changes: ReadonlyArray<InstalledChange>) => WhatsNewMessage.Reported({ changes: [...changes], build, historyHint: '', now })

const panel = Effect.fn('panel')(function* (...changes: ReadonlyArray<InstalledChange>) {
  const s = yield* HtmlScene.make(WhatsNewNoDeps, {})
  s.resolve(whatsNewUrl.reading, whatsNewUrl.defaults)
    .resolve(LoadChanges, reported(...changes))
    .resolve(LoadUpdate, upToDate)
  for (const { id, unread } of changes) if (unread) s.expectMount(SeenView({ id }))

  return s
})

/** `installation.updates` with nothing incoming: the panel shows no update section. */
const upToDate = WhatsNewMessage.UpdateReported({ behind: 0, incoming: [] })

describe('What’s new panel', () => {
  it.effect(
    'ui.contributions lists the what’s new panel for plugin-manager, as a bundled island',
    () =>
      Effect.gen(function* () {
        const { home } = yield* scratch
        const panels = yield* session({
          home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const entries = yield* kernel.invoke(uiContributions, {})

            return entries.flatMap(entry => (entry._tag === 'PanelKind' ? [entry] : []))
          }),
        })
        const panel = panels.find(entry => entry.id === 'whats-new')
        assert.isDefined(panel, 'the plugin manager offers a What’s new panel: the note has no view without it')
        assert.strictEqual(panel.plugin, 'plugin-manager')
        assert.strictEqual(panel.title, "What's new")
        assert.deepStrictEqual(panel.source, { _tag: 'Island', module: '@notrecode/plugin-manager/ui/whats-new' })
        // The packs kind stays: a second kind, not a replacement.
        assert.isDefined(panels.find(entry => entry.id === 'packs'))
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.effect('scene: changes sit under their day, with the busiest areas first in its summary', () =>
    Effect.gen(function* () {
      const s = yield* panel(change('a', 'Runs', 0), change('b', 'Threads', 0), change('c', 'Threads', 0), change('d', 'Memory', 1, false))
      s.expect(Locator.inside(Locator.attr('data-news-section', '2026-12-27'), HtmlLocator.role('heading', { name: 'Today' })))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-news-section', '2026-12-27'), Locator.attr('data-news-summary', '')))
        .toHaveText('Threads 2 · Runs 1')
        // One change says its own area: no summary repeats it.
        .expect(Locator.inside(Locator.attr('data-news-section', '2026-12-26'), Locator.attr('data-news-summary', '')))
        .toBeAbsent()
        .expect(Locator.attr('data-change', 'a'))
        .toHaveAttribute('data-unread')
        .expect(Locator.attr('data-change', 'd'))
        .toHaveAttribute('data-unread', false)
        .expect(Locator.attr('id', 'whats-new-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Week gathers the days of a week under one heading and keeps it in the link', () =>
    Effect.gen(function* () {
      const s = yield* panel(change('a', 'Runs', 0, false), change('b', 'Threads', 3, false), change('c', 'Memory', 8, false))
      s.click(HtmlLocator.role('button', { name: 'Week' }))
        .resolve(whatsNewUrl.writing, undefined)
        .expect(HtmlLocator.role('heading', { name: 'This week' }))
        .toExist()
        .expect(HtmlLocator.role('heading', { name: 'Last week' }))
        .toExist()
        .expect(Locator.attr('data-news-section', '2026-12-27'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: lines seen lose their mark and go out as one write', () =>
    Effect.gen(function* () {
      const s = yield* panel(change('a', 'Runs', 0), change('b', 'Threads', 0), change('c', 'Memory', 0))
      s.mounted(SeenView({ id: 'a' }), 'a')
        .mounted(SeenView({ id: 'b' }), 'b')
        .resolve(AwaitPause, WhatsNewMessage.PausedReading())
        .expectExact(SaveSeen.make({ seen: ['a', 'b'] }))
        .resolve(SaveSeen, WhatsNewMessage.SavedSeen())
        .expect(Locator.attr('data-change', 'a'))
        .toHaveAttribute('data-unread', false)
        .expect(Locator.attr('data-change', 'c'))
        .toHaveAttribute('data-unread')
    }),
  )

  it.effect('scene: Mark all read covers the build shown and leaves the list in place', () =>
    Effect.gen(function* () {
      const s = yield* panel(change('a', 'Runs', 0), change('b', 'Threads', 1))
      s.click(HtmlLocator.role('button', { name: 'Mark all read' }))
        .expectExact(MarkAll.make({ build }))
        .resolve(MarkAll, WhatsNewMessage.MarkedAll())
        .expect(Locator.attr('data-change', 'a'))
        .toHaveAttribute('data-unread', false)
        .expect(Locator.attr('data-change', 'b'))
        .toHaveAttribute('data-unread', false)
    }),
  )

  it.effect('scene: a busy day shows its first lines and opens the rest', () =>
    Effect.gen(function* () {
      const s = yield* panel(...Array.from({ length: 20 }, (_, index) => change(`c${index}`, 'Threads', 0, false)))
      s.expect(Locator.attr('data-change', 'c12'))
        .toBeAbsent()
        .click(HtmlLocator.role('button', { name: 'Show 8 more' }))
        .expect(Locator.attr('data-change', 'c19'))
        .toExist()
        .expect(Locator.attr('data-more', '2026-12-27'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Show more says when a line it hides is unread', () =>
    Effect.gen(function* () {
      const read = Array.from({ length: 14 }, (_, index) => change(`c${index}`, 'Threads', 0, false))
      const s = yield* HtmlScene.make(WhatsNewNoDeps, {})
      s.resolve(whatsNewUrl.reading, whatsNewUrl.defaults)
        .resolve(LoadChanges, reported(...read, change('late', 'Runs', 0)))
        .resolve(LoadUpdate, upToDate)
        .expect(HtmlLocator.role('button', { name: 'Show 3 more, some unread' }))
        .toExist()
    }),
  )

  it.effect('scene: nothing installed yet says so', () =>
    Effect.gen(function* () {
      const s = yield* panel()
      s.expect(Locator.attr('id', 'whats-new-empty')).toHaveText(/Nothing new yet/)
    }),
  )

  it.effect('scene: two instances keep their own span and their own marks', () =>
    Effect.gen(function* () {
      const one = yield* panel(change('a', 'Runs', 0))
      const two = yield* panel(change('a', 'Runs', 0))
      one
        .click(HtmlLocator.role('button', { name: 'Mark all read' }))
        .resolve(MarkAll, WhatsNewMessage.MarkedAll())
        .click(HtmlLocator.role('button', { name: 'Week' }))
        .resolve(whatsNewUrl.writing, undefined)
      two
        .expect(HtmlLocator.role('heading', { name: 'Today' }))
        .toExist()
        .expect(Locator.attr('data-change', 'a'))
        .toHaveAttribute('data-unread')
    }),
  )

  it.effect('scene: a failed read shows why, and no empty state claims there is nothing new', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WhatsNewNoDeps, {})
      s.resolve(whatsNewUrl.reading, whatsNewUrl.defaults)
        .resolve(LoadChanges, WhatsNewMessage.Failed({ message: 'The history could not be read' }))
        .resolve(LoadUpdate, upToDate)
        .expect(HtmlLocator.role('alert'))
        .toHaveText('The history could not be read')
        .expect(Locator.attr('id', 'whats-new-empty'))
        .toBeAbsent()
    }),
  )

  // Owner 2026-12-18: the Update chip said 4 new revisions while this panel said "Nothing new".
  it.effect('scene: the revisions the Update chip counts fill the panel with their changelog lines', () =>
    Effect.gen(function* () {
      const incoming = (short: string, subject: string, changelog?: string): IncomingRevision => ({
        commit: `${short}${'0'.repeat(32)}`,
        short,
        subject,
        author: 'Ada',
        at: 1_797_000_000_000,
        ...(changelog === undefined ? {} : { changelog }),
      })
      const s = yield* HtmlScene.make(WhatsNewNoDeps, {})
      s.resolve(whatsNewUrl.reading, whatsNewUrl.defaults)
        .resolve(LoadChanges, reported())
        .resolve(
          LoadUpdate,
          WhatsNewMessage.UpdateReported({
            behind: 3,
            incoming: [
              incoming('aaaaaaaa', 'feat(threads): hover the at-work count', 'Hover “at work” to see those threads.'),
              incoming('bbbbbbbb', 'chore(derived): regenerate', 'none'),
              incoming('cccccccc', 'fix(rail): one icon per panel'),
            ],
          }),
        )
        .expect(Locator.attr('data-change', 'aaaaaaaa'))
        .toHaveText(/Hover “at work” to see those threads\./)
        // `Changelog: none` decided there is nothing to tell a person.
        .expect(Locator.attr('data-change', 'bbbbbbbb'))
        .toBeAbsent()
        // No trailer: the subject stands in, as workstream.changelog does.
        .expect(Locator.attr('data-change', 'cccccccc'))
        .toHaveText(/One icon per panel/)
        .expect(Locator.attr('id', 'whats-new-empty'))
        .toBeAbsent()
        .click(HtmlLocator.role('button', { name: 'Update' }))
        .emitted(IslandEvents.OpenPanel({ kind: 'notrecode-update', params: {} }))
    }),
  )
})
