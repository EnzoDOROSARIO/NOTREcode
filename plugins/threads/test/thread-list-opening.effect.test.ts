// @vitest-environment happy-dom
import { BrowserHost } from '@effect/ui/html'
import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Queue, Schema, Stream } from 'effect'
import { type Thread, type ThreadsEvent, threadsList, threadsWatch } from '../src/contracts.ts'
import { LoadThreadsPage, ReadClock, ThreadList, ThreadListMessage, ThreadListNoDeps } from '../src/ui/thread-list.ts'

/**
 * How the list's first page and the feed's first snapshot meet. The page and the watch are asked for together, so the
 * first snapshot usually says nothing new; when the connection dropped before it came, it is the new server's and the
 * only word of the threads made meanwhile (2026-12-23: a thread created after a restart never appeared).
 */

const thread = (id: string, updatedAt = 1): Thread => ({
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

const snapshot = (cursor: string) => ThreadListMessage.Watched({ event: { _tag: 'Snapshot', threads: [], cursor } })

const pageAt = (since: string, threads: ReadonlyArray<Thread>) => ThreadListMessage.ReceivedPage({ threads, next: null, append: false, empty: [], since })

/** A list that asked for its first page and has no answer yet. */
const opened = Effect.gen(function* () {
  const s = (yield* Story.make(ThreadListNoDeps, {})).emitted(IslandEvents.TitleChanged({ title: '' }))
  s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))

  /** Answers the page read that waits, and the clock read each page asks for. */
  const answer = (since: string, threads: ReadonlyArray<Thread>) => {
    s.resolve(LoadThreadsPage, pageAt(since, threads))
    s.resolve(ReadClock, ThreadListMessage.Ticked({ now: 10_000 }))
  }
  const rows = () => s.model.threads.map(row => row.id)

  return { s, answer, rows }
})

describe("the feed's first snapshot", () => {
  it.effect('from a server started since the page was read, reads the page again', () =>
    Effect.gen(function* () {
      const { s, answer, rows } = yield* opened
      answer('old:9', [thread('a')])
      s.subscription('threads', snapshot('new:2'))
      answer('new:2', [thread('made-while-away', 2), thread('a')])
      s.expectNone()
      assert.deepStrictEqual(rows(), ['made-while-away', 'a'])
    }),
  )

  it.effect('that the page was already read after, asks for nothing', () =>
    Effect.gen(function* () {
      const { s, answer } = yield* opened
      answer('g:5', [thread('a')])
      s.subscription('threads', snapshot('g:5')).expectNone()
    }),
  )

  it.effect('that comes before the page waits for it, and asks for nothing when the page holds it', () =>
    Effect.gen(function* () {
      const { s, answer } = yield* opened
      s.subscription('threads', snapshot('g:5'))
      answer('g:6', [thread('a')])
      s.expectNone()
    }),
  )

  it.effect('that comes before the page and is newer reads the page again, once', () =>
    Effect.gen(function* () {
      const { s, answer, rows } = yield* opened
      s.subscription('threads', snapshot('new:2'))
      answer('old:9', [thread('a')])
      // The second answer is older again: what was remembered is used up, so the list does not ask for ever.
      answer('old:9', [thread('a')])
      s.expectNone()
      assert.deepStrictEqual(rows(), ['a'])
    }),
  )

  it.effect('reads the page again when the first page could not be read, before it or after it', () =>
    Effect.gen(function* () {
      const before = yield* opened
      before.s.subscription('threads', snapshot('new:2'))
      before.s.resolve(LoadThreadsPage, ThreadListMessage.Failed({ message: 'connection lost' }))
      before.answer('new:2', [thread('a')])
      before.s.expectNone()
      assert.deepStrictEqual(before.rows(), ['a'])

      const after = yield* opened
      after.s.resolve(LoadThreadsPage, ThreadListMessage.Failed({ message: 'connection lost' }))
      after.s.subscription('threads', snapshot('new:2'))
      after.answer('new:2', [thread('a')])
      after.s.expectNone()
      assert.deepStrictEqual(after.rows(), ['a'])
    }),
  )

  // A later snapshot can carry what no revision here counts (another host's shared row, an access given): never skipped.
  it.effect('is the only one compared: every later one reads the page again', () =>
    Effect.gen(function* () {
      const { s, answer } = yield* opened
      answer('g:5', [thread('a')])
      s.subscription('threads', snapshot('g:5')).expectNone()
      s.subscription('threads', snapshot('g:5'))
      answer('g:5', [thread('a')])
      s.expectNone()
    }),
  )
})

describe('the list on the page', () => {
  // The first snapshot is held back until the page is drawn: the feed the list reads must not swallow it.
  it.live("hears the feed's first snapshot", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<ThreadsEvent>()
      const reads = yield* Queue.unbounded<string>()
      const client = KernelClient.of({
        participant: { id: 'local', kind: 'human' },
        invoke: operation => {
          if (operation.id !== threadsList.id) return Effect.never
          const page = { threads: [thread('a')], next: null, empty: [], since: 'old:9' }
          return Effect.andThen(Queue.offer(reads, operation.id), Schema.decodeUnknownEffect(operation.output)(page).pipe(Effect.orDie))
        },
        invokeById: () => Effect.never,
        stream: operation =>
          operation.id === threadsWatch.id
            ? Stream.fromQueue(events).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie)))
            : Stream.never,
        generations: Stream.empty,
        status: Stream.empty,
        nextAttempt: Stream.empty,
        retryNow: Effect.void,
        protocol: Effect.succeed(2),
        backlog: Effect.succeed({ streams: 0, queued: 0 }),
      })
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* BrowserHost.mountEffect(ThreadList, {}, element, { head: false }).pipe(Effect.provideService(KernelClient, client))
      yield* Queue.take(reads)

      yield* Queue.offer(events, { _tag: 'Snapshot', threads: [], cursor: 'new:2' })
      const again = yield* Queue.take(reads).pipe(Effect.timeoutOption('3 seconds'))
      assert.strictEqual(again._tag, 'Some', 'the snapshot of the new server made the list read its page again')
    }).pipe(Effect.scoped),
  )
})
