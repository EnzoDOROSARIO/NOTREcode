import { assert, describe, it } from '@effect/vitest'
import type { AttentionItem } from '@maocode/inbox/contracts'
import type { Thread } from '@maocode/threads/contracts'
import type { HtmlBuilder } from 'foldkit/html'
import { Scene } from 'foldkit/test'
import { body } from '../src/web/views/thread-list-body.ts'
import { ThreadList } from '../src/web/views/thread-list.ts'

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

const answered = (message: typeof ThreadList.Message.Type) => body.update(ThreadList.init().model, message, undefined)

describe('thread list pages and search', () => {
  it('replaces the first page and appends the next one without duplicates', () => {
    const first = answered({ _tag: 'ReceivedPage', threads: [thread('a', 2), thread('b', 1)], next: 'cursor-1', append: false })
    assert.deepStrictEqual(
      first.model.threads.map(item => item.id),
      ['a', 'b'],
    )
    assert.strictEqual(first.model.next, 'cursor-1')

    const second = body.update(first.model, { _tag: 'ReceivedPage', threads: [thread('b', 1), thread('c', 0)], next: null, append: true }, undefined)
    assert.deepStrictEqual(
      second.model.threads.map(item => item.id),
      ['a', 'b', 'c'],
    )
    assert.strictEqual(second.model.next, null)
    assert.strictEqual(second.model.loadingMore, false)
  })

  it('asks for the next page with the cursor only when one exists', () => {
    const model = { ...ThreadList.init().model, next: 'cursor-1' }
    const more = body.update(model, { _tag: 'ReachedEnd' }, undefined)
    assert.strictEqual(more.commands?.[0]?.name, 'LoadThreadsPage')
    assert.deepStrictEqual(more.commands?.[0]?.args, { cursor: 'cursor-1', append: true })
    assert.strictEqual(more.model.loadingMore, true)

    const last = body.update({ ...model, next: null }, { _tag: 'ReachedEnd' }, undefined)
    assert.strictEqual(last.commands, undefined)

    const loaded = body.update({ ...model, loadingMore: true }, { _tag: 'ReachedEnd' }, undefined)
    assert.strictEqual(loaded.commands, undefined)
  })

  it('replaces the list with search hits while the query is typed, and clears on Escape', () => {
    const typed = body.update({ ...ThreadList.init().model, threads: [thread('a', 2)] }, { _tag: 'TypedQuery', value: 'Say hi' }, undefined)
    assert.strictEqual(typed.model.query, 'Say hi')
    assert.strictEqual(typed.model.searching, true)
    const found = body.update(typed.model, { _tag: 'FoundHits', hits: [{ thread: thread('a', 2), snippet: 'Say hi', matches: 1 }] }, undefined)
    assert.strictEqual(found.model.hits.length, 1)
    assert.strictEqual(found.model.searching, false)
    const cleared = body.update(found.model, { _tag: 'ClearedQuery' }, undefined)
    assert.strictEqual(cleared.model.query, '')
    assert.deepStrictEqual(cleared.model.hits, [])
    assert.deepStrictEqual(
      cleared.model.threads.map(item => item.id),
      ['a'],
    )
  })

  it('tells the shell which thread to open', () => {
    const selected = answered({ _tag: 'Selected', threadId: 'a', title: 'Alpha' })
    assert.deepStrictEqual(selected.outMessage, { _tag: 'SelectedThread', threadId: 'a', title: 'Alpha', newTab: false })
    const beside = answered({ _tag: 'Selected', threadId: 'a', title: 'Alpha', newTab: true })
    assert.deepStrictEqual(beside.outMessage, { _tag: 'SelectedThread', threadId: 'a', title: 'Alpha', newTab: true })
    assert.strictEqual(answered({ _tag: 'StartedNew' }).outMessage?._tag, 'StartedThread')
  })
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

describe('thread list unread badges', () => {
  it('counts unread inbox rows per thread and clears them with inbox.markRead when the thread is opened', () => {
    const snapshot = answered({ _tag: 'ReceivedInbox', event: { _tag: 'Snapshot', items: [item('i1', 'a'), item('i2', 'a'), item('i3', null)], cursor: 3 } })
    assert.deepStrictEqual(snapshot.model.unread, [
      { id: 'i1', thread: 'a' },
      { id: 'i2', thread: 'a' },
    ])
    const opened = body.update(snapshot.model, { _tag: 'Selected', threadId: 'a', title: 'a' }, undefined)
    assert.strictEqual(opened.commands?.[0]?.name, 'MarkRead')
    assert.deepStrictEqual(opened.commands?.[0]?.args, { ids: ['i1', 'i2'] })

    const removed = body.update(opened.model, { _tag: 'ReceivedInbox', event: { _tag: 'Removed', id: 'i1', cursor: 4 } }, undefined)
    assert.deepStrictEqual(removed.model.unread, [{ id: 'i2', thread: 'a' }])
    const arrivedWhileOpen = body.update(removed.model, { _tag: 'ReceivedInbox', event: { _tag: 'Upserted', item: item('i4', 'a'), cursor: 5 } }, undefined)
    assert.deepStrictEqual(arrivedWhileOpen.commands?.[0]?.args, { ids: ['i4'] }, 'rows of the open thread are read as they arrive')
    const elsewhere = body.update(arrivedWhileOpen.model, { _tag: 'ReceivedInbox', event: { _tag: 'Upserted', item: item('i5', 'b'), cursor: 6 } }, undefined)
    assert.deepStrictEqual(elsewhere.commands ?? [], [], 'another thread keeps its badge')
    assert.deepInclude(elsewhere.model.unread, { id: 'i5', thread: 'b' })
  })
})

describe('the thread list rename', () => {
  it('refuses an empty name in place: no rename is sent, the field stays open, and the row says why', () => {
    const renaming = { ...ThreadList.init().model, threads: [thread('a', 2)], renaming: { threadId: 'a', title: 'a' } }
    const typed = body.update(renaming, { _tag: 'TypedRename', value: '   ' }, undefined)
    const committed = body.update(typed.model, { _tag: 'CommittedRename', threadId: 'a' }, undefined)
    assert.deepStrictEqual(committed.commands ?? [], [], 'the empty name is not written')
    assert.deepStrictEqual(committed.model.renaming, { threadId: 'a', title: '   ' }, 'the field keeps what was typed')

    // The row itself: the open field, and the line that says why Enter saves nothing.
    Scene.scene(
      {
        update: (model: typeof ThreadList.Model.Type, message: typeof ThreadList.Message.Type) => body.update(model, message, undefined),
        view: (model: typeof ThreadList.Model.Type, h) => viewOfBody(model, h),
      },
      Scene.given(typed.model),
      Scene.expect(Scene.selector('#rename-a')).toExist(),
      Scene.expect(Scene.text('A thread needs a title.')).toExist(),
      Scene.keydown(Scene.selector('#rename-a'), 'Enter'),
      Scene.expect(Scene.selector('#rename-a')).toExist(),
      Scene.expect(Scene.selector('#rename-empty-a')).toExist(),
    )
  })
})

/** The row list as the sidebar draws it: the body's view holds no inputs of its own beyond which row is current. */
const viewOfBody = (model: typeof ThreadList.Model.Type, h: HtmlBuilder<typeof ThreadList.Message.Type>) => {
  const view = body.view
  if (view === undefined) throw new Error('the thread list body has no view')
  return view(model, { activeId: '', openIds: [] }, h)
}
