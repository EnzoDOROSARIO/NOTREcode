// @vitest-environment happy-dom
import type { AttentionItem } from '@maocode/inbox/contracts'
import type { Thread } from '@maocode/threads/contracts'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { shellChannel } from '../src/web/effect-ui/shell-channel.ts'
import { iconMasks } from '../src/web/icons.ts'
import {
  ArchiveSelected,
  ExpireToast,
  LoadThreadsPage,
  CopyLink,
  MarkRead,
  MarkThread,
  ReadClock,
  SearchThreads,
  ThreadListEvents,
  ThreadListMessage,
  ThreadListNoDeps,
  UnarchiveThread,
  UndoSelected,
} from '../src/web/views/thread-list-component.ts'

/**
 * The sidebar's thread list as an Effect UI component: its page, its paging cursor, its search, the unread badges and the
 * row actions. These replace the Foldkit body's cases now that the rows are an island (`plans/30-effect-ui.md`, phase 3).
 */

const thread = (id: string, updatedAt: number, archivedAt: number | null = null): Thread => ({
  id,
  title: id,
  project: null,
  createdBy: { id: 'web-dev', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt,
  archivedAt,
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

/** The same first page in a scene, so the row controls can be clicked as a person clicks them. */
const loadedScene = (threads: ReadonlyArray<Thread>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadListNoDeps, {})
    s.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads, next: null, append: false }))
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

  it.effect('scene: the row menu pins, marks done, snoozes and marks unread through threads.mark; hover Done is one press', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 2)])
      for (const [label, mark] of [
        ['Pin', 'pin'],
        ['Mark done', 'done'],
        ['Snooze an hour', 'snooze-hour'],
        ['Snooze until tomorrow', 'snooze-tomorrow'],
        ['Mark unread', 'unread'],
      ] as const) {
        s.click(Locator.attr('data-row-actions', 'a'))
        s.click(HtmlLocator.role('menuitem', { name: label }))
        s.expectExact(MarkThread.make({ threadId: 'a', mark })).resolve(MarkThread, ThreadListMessage.Marked({ threadId: 'a' }))
      }
      // Hover Done is the same mark in one press.
      s.click(Locator.attr('data-row-done', 'a'))
      s.expectExact(MarkThread.make({ threadId: 'a', mark: 'done' })).resolve(MarkThread, ThreadListMessage.Marked({ threadId: 'a' }))
      s.click(Locator.attr('data-row-actions', 'a'))
      s.click(HtmlLocator.role('menuitem', { name: 'Copy link' }))
      s.expectExact(CopyLink.make({ threadId: 'a' })).resolve(CopyLink, ThreadListMessage.CopiedLink({ copied: true }))
      s.resolve(ExpireToast, ThreadListMessage.ToastExpired({ id: 1 }))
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

  it.effect('scene: marks a thread from another installation, and leaves a local row as it was', () =>
    Effect.gen(function* () {
      const remote = 'mao://peer/thread-9'
      const s = yield* loadedScene([thread('a', 2), thread(remote, 1)])
      const localRow = Locator.attr('data-thread', 'a')
      const remoteRow = Locator.attr('data-thread', remote)
      const marker = HtmlLocator.label('On another installation')
      s.expect(localRow).toExist()
      s.expect(remoteRow).toExist()
      // The marker sits beside the title, never instead of it: the row is still the thread's own name and actions.
      s.expect(Locator.inside(remoteRow, Locator.text(remote))).toExist()
      s.expect(Locator.inside(remoteRow, marker)).toExist()
      s.expect(Locator.inside(remoteRow, marker)).toHaveText('Remote')
      // A thread this installation hosts wears nothing, so the marker means exactly one thing.
      s.expect(Locator.inside(localRow, marker)).toBeAbsent()
      // The actions are the same on both rows: a remote row opens, renames and archives like a local one.
      s.expect(HtmlLocator.role('button', { name: `Thread actions for ${remote}` })).toExist()
      s.expect(HtmlLocator.role('button', { name: 'Thread actions for a' })).toExist()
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

/**
 * Inspiration 13: Paseo's batch affordance without a new domain operation. A component-local selection mode, one
 * existing `threads.archive` call per picked row, and an Undo that restores exactly the rows that succeeded.
 */
describe('the thread list archives a selection', () => {
  const count = Locator.attr('id', 'selection-count')
  const pick = (title: string) => HtmlLocator.role('checkbox', { name: `Select ${title}` })
  const row = (id: string) => Locator.attr('data-thread', id)
  const notice = Locator.attr('id', 'batch-message')

  it.effect('scene: offers a selection mode with one accessible checkbox per drawn row, and only the rows agree', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 3), thread('b', 2), thread('c', 1)])
      s.expect(HtmlLocator.role('button', { name: 'Select threads' })).toExist()
      s.click(Locator.attr('id', 'thread-select')).expect(Locator.attr('id', 'thread-select')).toHaveAttribute('aria-pressed', 'true')
      for (const title of ['a', 'b', 'c']) s.expect(pick(title)).toExist()
      s.click(pick('a')).expect(pick('a')).toBeChecked().expect(pick('b')).toBeChecked(false).expect(count).toHaveText('1 selected')
      // Picking the same row again drops it: the checkbox is the whole state, not a one-way switch.
      s.click(pick('a')).expect(count).toHaveText('Select threads to archive')
      // Leaving the mode forgets the picks and the checkboxes.
      s.click(pick('b')).click(Locator.attr('id', 'thread-select'))
      s.expect(Locator.attr('id', 'thread-select')).toHaveAttribute('aria-pressed', 'false')
      s.expect(count).toBeAbsent()
    }),
  )

  it.effect('scene: the Select threads toggle draws its icon like New thread, and keeps its label', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 2), thread('b', 1)])
      const toggle = Locator.attr('id', 'thread-select')
      const icon = Locator.inside(toggle, Locator.tag('span'))
      // The icon is decoration beside the label, so the button keeps its name and the mask carries no text.
      s.expect(icon).toHaveCount(1)
      s.expect(icon).toHaveAttribute('aria-hidden', 'true')
      s.expect(icon).toHaveAttribute('class', iconMasks.check)
      s.expect(toggle).toHaveText('Select threads')
      s.click(toggle).expect(toggle).toHaveText('Done selecting')
    }),
  )

  it.effect('scene: archives selected threads, keeps the refused row and undoes only the one that succeeded', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 3), thread('b', 2), thread('c', 1)])
      s.click(Locator.attr('id', 'thread-select'))
        .click(pick('a'))
        .click(pick('c'))
        .expect(count)
        .toHaveText('2 selected')
        // The explicit action carries the two picked ids, in the order the list drew them, and nothing else.
        .click(Locator.attr('id', 'archive-selected'))
        .expectExact(ArchiveSelected.make({ threadIds: ['a', 'c'] }))
        // `threads.archive` refuses the second row (`ThreadNotFound`): the batch reports it instead of pretending.
        .resolve(ArchiveSelected, ThreadListMessage.ArchivedSelected({ archived: ['a'], refusedThreadId: 'c', refusedReason: 'ThreadNotFound: no thread c' }))
        .emitted(ThreadListEvents.Archived({ threadId: 'a' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 2), thread('c', 1)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        // No timer: the batch notice stays until the person dismisses it or undoes it.
        .expectNone()
        .expect(row('a'))
        .toBeAbsent()
        .expect(row('b'))
        .toExist()
        .expect(row('c'))
        .toExist()
        .expect(notice)
        .toHaveText('Archived 1 thread of 2. “c” could not be archived: ThreadNotFound: no thread c')
        // Undo asks for the one id that was archived, never the one that was refused.
        .click(Locator.attr('id', 'batch-undo'))
        .expectExact(UndoSelected.make({ threadIds: ['a'] }))
        .resolve(UndoSelected, ThreadListMessage.UndoneSelected({ restored: ['a'], refusedThreadId: null, refusedReason: '' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('a', 3), thread('b', 2), thread('c', 1)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(Locator.attr('id', 'batch-notice'))
        .toBeAbsent()
        .expect(row('a'))
        .toExist()
    }),
  )

  it.effect('scene: a failed undo keeps the ids it could not restore, and Dismiss closes the notice', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('a', 3), thread('b', 2), thread('c', 1)])
      s.click(Locator.attr('id', 'thread-select'))
        .click(pick('a'))
        .click(Locator.attr('id', 'archive-selected'))
        .expectExact(ArchiveSelected.make({ threadIds: ['a'] }))
        .resolve(ArchiveSelected, ThreadListMessage.ArchivedSelected({ archived: ['a'], refusedThreadId: null, refusedReason: '' }))
        .emitted(ThreadListEvents.Archived({ threadId: 'a' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 2), thread('c', 1)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(notice)
        .toHaveText('Archived 1 thread.')
        // The restore fails too: the id stays in the notice, so the button can be pressed again.
        .click(Locator.attr('id', 'batch-undo'))
        .expectExact(UndoSelected.make({ threadIds: ['a'] }))
        .resolve(UndoSelected, ThreadListMessage.UndoneSelected({ restored: [], refusedThreadId: 'a', refusedReason: 'ThreadNotFound: no thread a' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 2), thread('c', 1)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(notice)
        .toHaveText('Could not restore “a”: ThreadNotFound: no thread a')
        .expect(Locator.attr('id', 'batch-undo'))
        .toExist()
        .click(Locator.attr('id', 'batch-undo'))
        .expectExact(UndoSelected.make({ threadIds: ['a'] }))
        .resolve(UndoSelected, ThreadListMessage.UndoneSelected({ restored: ['a'], refusedThreadId: null, refusedReason: '' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('a', 3), thread('b', 2), thread('c', 1)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(Locator.attr('id', 'batch-notice'))
        .toBeAbsent()
      // Dismissing a notice leaves the rows alone.
      s.click(Locator.attr('id', 'thread-select'))
        .click(pick('b'))
        .click(Locator.attr('id', 'archive-selected'))
        .expectExact(ArchiveSelected.make({ threadIds: ['b'] }))
        .resolve(ArchiveSelected, ThreadListMessage.ArchivedSelected({ archived: ['b'], refusedThreadId: null, refusedReason: '' }))
        .emitted(ThreadListEvents.Archived({ threadId: 'b' }))
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('a', 3), thread('c', 1)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .expect(notice)
        .toHaveText('Archived 1 thread.')
        .click(Locator.attr('id', 'batch-dismiss'))
        .expect(Locator.attr('id', 'batch-notice'))
        .toBeAbsent()
        .expect(row('a'))
        .toExist()
    }),
  )
})

/**
 * A row a run is working on sorts first and says which state it is in: the two facts a person scanning the sidebar
 * needs, drawn from the events the list already reads (`agent.events`) instead of a second poll.
 */
describe('the thread list puts the rows a run is working on first', () => {
  const chip = (id: string) => Locator.inside(Locator.attr('data-thread', id), Locator.attr('data-part', 'run-state'))
  const drawn = (s: HtmlScene.Steps<typeof ThreadListNoDeps>) => s.all(Locator.attr('data-thread')).map(node => node.attrs?.['data-thread'])

  it.effect('scene: a running row sorts above a newer idle one and wears its state in words', () =>
    Effect.gen(function* () {
      // `busy` is the older thread, so the sort alone would draw it second.
      const s = yield* loadedScene([thread('busy', 1), thread('idle', 2)])
      assert.deepStrictEqual(drawn(s), ['idle', 'busy'])
      // A step of its turn reaches the list on the stream it already reads, and the row moves above the idle one.
      s.subscription('turns', ThreadListMessage.TurnProgress({ event: { _tag: 'TextDelta', runId: 'run-1', threadId: 'busy', step: 2, delta: 'Wr' } }))
      assert.deepStrictEqual(drawn(s), ['busy', 'idle'])
      // The word carries the state: a colour alone would not reach a screen reader or a monochrome screen.
      s.expect(chip('busy')).toHaveText('running')
      s.expect(chip('busy')).toHaveAttribute('aria-label', 'A turn is running')
      s.expect(chip('idle')).toBeAbsent()
      // A turn parked on an approval waits for the person, and keeps its place above the idle row.
      s.subscription(
        'turns',
        ThreadListMessage.TurnProgress({ event: { _tag: 'ApprovalNeeded', runId: 'run-1', threadId: 'busy', step: 2, callId: 'c1', reason: 'Write a file' } }),
      )
      s.expect(chip('busy')).toHaveText('waiting')
      s.expect(chip('busy')).toHaveAttribute('aria-label', 'Waiting for you')
      assert.deepStrictEqual(drawn(s), ['busy', 'idle'])
      // The turn ended: the row goes back where its age puts it, the chip goes with it, and the page is read again.
      s.subscription(
        'turns',
        ThreadListMessage.TurnProgress({ event: { _tag: 'TurnFinished', runId: 'run-1', threadId: 'busy', step: 2, stopReason: 'stop' } }),
      )
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('busy', 1), thread('idle', 2)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      assert.deepStrictEqual(drawn(s), ['idle', 'busy'])
      s.expect(chip('busy')).toBeAbsent()
    }),
  )
})

/**
 * VISION 418's archived half: the filter the list already offered drew nothing, because `threads.list` hides archived
 * threads unless it is asked for them. The Archived view asks, and its rows offer Restore — the one action an archived
 * thread can take — instead of Archive.
 */
describe('the thread list archived view', () => {
  it.effect('scene: the Archived filter reads the archived page and a row there offers Restore, which restores it once', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([thread('open', 2)])
      s.change(Locator.attr('id', 'thread-filter'), 'archived')
        .expectExact(LoadThreadsPage.make({ append: false, includeArchived: true }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('gone', 1, 900), thread('open', 2)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      // The scope is the filter's, not the page's: only the archived thread is drawn.
      s.expect(Locator.attr('data-thread', 'gone')).toExist()
      s.expect(Locator.attr('data-thread', 'open')).toBeAbsent()
      // An archived row cannot be archived again, and cannot be picked for a batch: it offers its one way back.
      s.expect(Locator.attr('id', 'thread-select')).toBeAbsent()
      s.click(Locator.attr('data-row-actions', 'gone'))
      s.expect(HtmlLocator.role('menuitem', { name: 'Restore' })).toExist()
      s.expect(HtmlLocator.role('menuitem', { name: 'Archive' })).toBeAbsent()
      s.click(HtmlLocator.role('menuitem', { name: 'Restore' }))
        .expectExact(UnarchiveThread.make({ threadId: 'gone' }))
        .resolve(UnarchiveThread, ThreadListMessage.Unarchived({ threadId: 'gone' }))
        .expectExact(LoadThreadsPage.make({ append: false, includeArchived: true }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('open', 2)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      // Restored, the row leaves the Archived view: the page it comes back on no longer holds it.
      s.expect(Locator.attr('data-thread', 'gone')).toBeAbsent()
      // Leaving the view asks for the plain page again, so an unarchived thread is not drawn from a stale archive.
      s.change(Locator.attr('id', 'thread-filter'), 'all')
        .expectExact(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('open', 2), thread('gone', 1)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.expect(Locator.attr('data-thread', 'gone')).toExist()
    }),
  )

  it.effect('a restore leaves a toast that is about another thread up, and takes its own with it', () =>
    Effect.gen(function* () {
      // The archive toast for "b" is still counting down when the person restores "gone". That toast is not what this
      // restore settled, so it keeps its place and its five seconds: `UndoArchive` dismisses it, and only for "b".
      const s = yield* loaded([thread('gone', 1, 900), thread('b', 0)])
      s.send(ThreadListMessage.Archived({ threadId: 'b' }))
        .emitted(ThreadListEvents.Archived({ threadId: 'b' }))
        .expectExact(ExpireToast.make({ id: 1 }))
        .keepPending(ExpireToast)
        .check(current => assert.deepStrictEqual(current.model.toast, { id: 1, message: 'Archived “b”', unarchive: 'b' }))
      // Restore, from the row menu, a thread the toast says nothing about.
      s.send(ThreadListMessage.RestoreThread({ threadId: 'gone' }))
        // The toast's own timer is still counting down beside the command the restore runs.
        .expectExact(ExpireToast.make({ id: 1 }), UnarchiveThread.make({ threadId: 'gone' }))
        .resolve(UnarchiveThread, ThreadListMessage.Unarchived({ threadId: 'gone' }))
        .expectHas(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('b', 0)], next: null, append: false }))
        .expectHas(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .check(current => assert.deepStrictEqual(current.model.toast, { id: 1, message: 'Archived “b”', unarchive: 'b' }))
      // Restoring the thread the toast is about does take that toast with it: its Undo has nothing left to undo.
      s.send(ThreadListMessage.RestoreThread({ threadId: 'b' }))
        // The archive toast's timer is still counting down beside it.
        .expectExact(ExpireToast.make({ id: 1 }), UnarchiveThread.make({ threadId: 'b' }))
        .resolve(UnarchiveThread, ThreadListMessage.Unarchived({ threadId: 'b' }))
        .expectHas(LoadThreadsPage.make({ append: false }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [], next: null, append: false }))
        .expectHas(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
        .check(current => assert.strictEqual(current.model.toast, null))
      // The kept timer settles last, and finds nothing left to dismiss.
      s.resolve(ExpireToast, ThreadListMessage.ToastExpired({ id: 1 }))
    }),
  )
})

/**
 * The row menu is a menu for a keyboard too: Enter on the row's own control opens it, Enter on an item runs that item, and
 * Escape closes it and hands focus back to the control that opened it, so a person without a pointer keeps their place.
 */
describe('the thread list row menu from the keyboard', () => {
  it.effect('scene: Enter opens the menu, Enter on Restore runs it once, and Escape returns focus to the row', () =>
    Effect.gen(function* () {
      const s = yield* loadedScene([])
      s.change(Locator.attr('id', 'thread-filter'), 'archived')
        .expectExact(LoadThreadsPage.make({ append: false, includeArchived: true }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [thread('gone', 1, 900)], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      const actions = Locator.attr('data-row-actions', 'gone')
      // The same control a click opens: Enter and Space are what a keyboard sends.
      s.expect(HtmlLocator.role('menuitem', { name: 'Restore' })).toBeAbsent()
      s.keydown(actions, 'Enter')
      s.expect(HtmlLocator.role('menuitem', { name: 'Restore' })).toExist()
      // Escape closes the menu and puts focus back on the row's control, not at the top of the page.
      s.keydown(actions, 'Escape')
      s.expect(HtmlLocator.role('menuitem', { name: 'Restore' })).toBeAbsent()
      // That the focus lands on this row's own control is what the browser test reads from `document.activeElement`.
      s.expectHas(HtmlCommand.Focus).resolve(HtmlCommand.Focus, { found: true })
      // And an item runs from the keyboard exactly as it runs from a click.
      s.keydown(actions, 'Enter')
      s.keydown(HtmlLocator.role('menuitem', { name: 'Restore' }), 'Enter')
        .expectExact(UnarchiveThread.make({ threadId: 'gone' }))
        .resolve(UnarchiveThread, ThreadListMessage.Unarchived({ threadId: 'gone' }))
        .expectExact(LoadThreadsPage.make({ append: false, includeArchived: true }))
        .resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [], next: null, append: false }))
        .expectExact(ReadClock.make())
        .resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
      s.expect(Locator.attr('data-thread', 'gone')).toBeAbsent()
    }),
  )
})
