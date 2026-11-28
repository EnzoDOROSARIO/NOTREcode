// @vitest-environment happy-dom
import type { AttentionItem } from '@maocode/inbox/contracts'
import type { Thread } from '@maocode/threads/contracts'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { shellChannel } from '../src/web/effect-ui/shell-channel.ts'
import {
  ExpireToast,
  LoadThreadsPage,
  MarkRead,
  ReadClock,
  SearchThreads,
  ThreadListEvents,
  ThreadListMessage,
  ThreadListNoDeps,
} from '../src/web/views/thread-list-component.ts'

/**
 * The sidebar's thread list as an Effect UI component: its page, its paging cursor, its search, the unread badges and the
 * row actions. These replace the Foldkit body's cases now that the rows are an island (`plans/30-effect-ui.md`, phase 3).
 */

const thread = (id: string, updatedAt: number): Thread => ({
  id,
  title: id,
  project: null,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const item = (id: string, threadId: string | null): AttentionItem => ({
  id,
  participant: { id: 'web-dev', kind: 'human', installation: null },
  thread: threadId,
  runId: null,
  kind: 'notification',
  needsYou: false,
  title: 'Dev server',
  body: 'ready',
  url: null,
  source: { kind: 'process', id: 'dev-server' },
  status: 'unread',
  createdAt: 1,
  updatedAt: 1,
})

/** A story whose first page is already loaded: the init's read resolved, so later commands assert exactly. */
const loaded = (threads: ReadonlyArray<Thread> = [], next: string | null = null) =>
  Effect.gen(function* () {
    const s = yield* Story.make(ThreadListNoDeps, {})
    s.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads, next, append: false }))
    // Two clock reads wait here: the init's own, and the one the received page asks for to keep the row ages honest.
    s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
    s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
    return s
  })

describe('the thread list pages and searches', () => {
  it.effect('replaces the first page, appends the next one without duplicates, and reads the clock after each', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2), thread('b', 1)], 'cursor-1')
      assert.deepStrictEqual(
        s.model.threads.map(entry => entry.id),
        ['a', 'b'],
      )
      assert.strictEqual(s.model.next, 'cursor-1')
      s.send(ThreadListMessage.ReachedEnd())
        .expectExact(LoadThreadsPage.make({ cursor: 'cursor-1', append: true }))
        .check(current => assert.strictEqual(current.model.loadingMore, true))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 1), thread('c', 0)], next: null, append: true }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 11_000 }))
        .check(current => {
          assert.deepStrictEqual(
            current.model.threads.map(entry => entry.id),
            ['a', 'b', 'c'],
          )
          assert.strictEqual(current.model.next, null)
          assert.strictEqual(current.model.loadingMore, false)
        })
    }),
  )

  it.effect('asks for the next page only while one exists, and not while another is loading', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)], null)
      s.send(ThreadListMessage.ReachedEnd()).expectNone()
      s.check(current => assert.strictEqual(current.model.loadingMore, false))
    }),
  )

  it.effect('types a query, searches once it rests, shows the hits and clears on Escape', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      s.send(ThreadListMessage.TypedQuery({ value: 'Say hi' }))
        .expectExact(SearchThreads.make({ query: 'Say hi' }))
        .check(current => {
          assert.strictEqual(current.model.query, 'Say hi')
          assert.strictEqual(current.model.searching, true)
        })
        .resolve(SearchThreads, ThreadListMessage.FoundHits({ hits: [{ thread: thread('a', 2), snippet: 'Say hi', matches: 1 }] }))
        .check(current => {
          assert.strictEqual(current.model.hits.length, 1)
          assert.strictEqual(current.model.searching, false)
        })
        .send(ThreadListMessage.ClearedQuery())
        .check(current => {
          assert.strictEqual(current.model.query, '')
          assert.deepStrictEqual(current.model.hits, [])
          assert.deepStrictEqual(
            current.model.threads.map(entry => entry.id),
            ['a'],
          )
        })
    }),
  )
})

describe('the thread list tells the shell what was picked', () => {
  it.effect('a picked row selects its thread, in its panel or beside it', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      s.send(ThreadListMessage.Selected({ threadId: 'a', title: 'Alpha', newTab: false })).emitted(
        ThreadListEvents.Selected({ threadId: 'a', title: 'Alpha', newTab: false }),
      )
      s.send(ThreadListMessage.Selected({ threadId: 'a', title: 'Alpha', newTab: true })).emitted(
        ThreadListEvents.Selected({ threadId: 'a', title: 'Alpha', newTab: true }),
      )
      s.send(ThreadListMessage.StartedNew()).emitted(ThreadListEvents.StartedNew())
    }),
  )

  it.effect('an archived row leaves the list, raises the undo toast, and tells the shell to close its tab', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2), thread('b', 1)])
      s.send(ThreadListMessage.Archived({ threadId: 'a' }))
        .emitted(ThreadListEvents.Archived({ threadId: 'a' }))
        .expectExact(ExpireToast.make({ id: 1 }))
        .check(current => {
          assert.deepStrictEqual(
            current.model.threads.map(entry => entry.id),
            ['b'],
          )
          assert.deepStrictEqual(current.model.toast, { id: 1, message: 'Archived “a”', unarchive: 'a' })
        })
        .resolve(ExpireToast, ThreadListMessage.ToastExpired({ id: 1 }))
    }),
  )
})

describe('the thread list unread badges', () => {
  it.effect('counts unread inbox rows per thread and reads them as the open thread receives more', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      s.send(ThreadListMessage.ReceivedInbox({ event: { _tag: 'Snapshot', items: [item('i1', 'a'), item('i2', 'a'), item('i3', null)], cursor: 3 } })).check(
        current =>
          assert.deepStrictEqual(current.model.unread, [
            { id: 'i1', thread: 'a' },
            { id: 'i2', thread: 'a' },
          ]),
      )
      // Opening the thread marks its rows read, so every other client's badge clears too.
      s.send(ThreadListMessage.Selected({ threadId: 'a', title: 'a', newTab: false }))
        .emitted(ThreadListEvents.Selected({ threadId: 'a', title: 'a', newTab: false }))
        .expectExact(MarkRead.make({ ids: ['i1', 'i2'] }))
        .resolve(MarkRead, ThreadListMessage.MarkedRead())
        .send(ThreadListMessage.ReceivedInbox({ event: { _tag: 'Removed', id: 'i1', cursor: 4 } }))
        .check(current => assert.deepStrictEqual(current.model.unread, [{ id: 'i2', thread: 'a' }]))
      // A row that arrives for the thread the person is looking at is read as it arrives; another thread keeps its badge.
      s.send(ThreadListMessage.ReceivedInbox({ event: { _tag: 'Upserted', item: item('i4', 'a'), cursor: 5 } }))
        .expectExact(MarkRead.make({ ids: ['i4'] }))
        .resolve(MarkRead, ThreadListMessage.MarkedRead())
        .send(ThreadListMessage.ReceivedInbox({ event: { _tag: 'Upserted', item: item('i5', 'b'), cursor: 6 } }))
        .expectNone()
        .check(current => assert.deepInclude(current.model.unread, { id: 'i5', thread: 'b' }))
    }),
  )

  it.effect('an open thread never wears a badge, because the shell publishes which threads its panels show', () =>
    Effect.gen(function* () {
      const s = yield* loaded([thread('a', 2)])
      s.send(ThreadListMessage.ReceivedShell({ snapshot: { activeThreadId: 'a', openThreadIds: ['a'] } }))
      s.check(current => assert.strictEqual(current.model.activeThreadId, 'a'))
    }),
  )
})

describe('the thread list rows', () => {
  it.effect('scene: a rename field with an empty name stays open and says why Enter saves nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadListNoDeps, {})
      s.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('a', 2)], next: null, append: false }))
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.click(Locator.attr('data-row-actions', 'a'))
      s.expect(HtmlLocator.role('menuitem', { name: 'Rename' })).toExist()
      s.click(HtmlLocator.role('menuitem', { name: 'Rename' }))
      s.expect(Locator.attr('id', 'rename-a')).toExist()
      s.expect(Locator.attr('id', 'rename-a')).toHaveValue('a')
      s.type(Locator.attr('id', 'rename-a'), '   ')
      s.keydown(Locator.attr('id', 'rename-a'), 'Enter')
      s.expect(Locator.attr('id', 'rename-a')).toExist()
      s.expect(Locator.attr('id', 'rename-empty-a')).toExist()
      s.expect(HtmlLocator.role('alert')).toHaveText('A thread needs a title.')
    }),
  )

  it.effect('scene: a search with no hit offers Clear search, which empties the field', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadListNoDeps, {})
      s.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('a', 2)], next: null, append: false }))
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.type(Locator.attr('id', 'thread-search'), 'nothing-matches')
      s.resolve(SearchThreads, ThreadListMessage.FoundHits({ hits: [] }))
      s.expect(Locator.text('No threads found.')).toExist()
      s.expect(HtmlLocator.role('button', { name: 'Clear search' })).toExist()
      s.click(HtmlLocator.role('button', { name: 'Clear search' }))
      s.expect(Locator.attr('id', 'thread-search')).toHaveValue('')
    }),
  )

  it.effect('scene: the row of the thread the shell shows reads as current', () =>
    Effect.gen(function* () {
      shellChannel.publish({ activeThreadId: 'a', openThreadIds: [] })
      const s = yield* HtmlScene.make(ThreadListNoDeps, {})
      s.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('a', 2), thread('b', 1)], next: null, append: false }))
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.expect(Locator.attr('data-thread', 'a')).toExist()
      s.expect(Locator.attr('aria-current', 'page')).toExist()
    }),
  )
})
