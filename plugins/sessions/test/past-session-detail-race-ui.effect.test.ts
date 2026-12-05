import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { SearchHit, SessionMessage, SessionSummary } from '../src/contracts.ts'
import { Effect } from 'effect'
import { PastSessionsMessage, PastSessionsNoDeps, pastSessionsUrl, SearchSessions, ShowSession } from '../src/ui/past-sessions.ts'

/**
 * Settings › Past sessions: a session read (`sessions.show`) belongs to the request that asked for it, never to the
 * panel as a whole. Its Commands run `mode: 'switch'`, and a switch only cuts a read when another read of the same
 * group replaces it: closing the open session — a row pressed again, or a Back that leaves it — issues no replacement,
 * so the page that read still owes arrives at a reader who has moved on. The reducer is what keeps that page out of the
 * section, and what stops a second Load more from asking for the same offset twice: both land as messages, after the
 * reader's Model already moved.
 */

const session = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: 'claude:abc',
  source: 'claude',
  title: 'Fix the flaky checkout test',
  cwd: '/home/me/project',
  startedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_900_000,
  messages: 12,
  path: '/home/me/.claude/projects/project/abc.jsonl',
  ...over,
})

const other = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  ...session(),
  id: 'codex:xyz',
  source: 'codex',
  title: 'Rename the auth module',
  ...over,
})

const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
  session: session(),
  snippet: 'the checkout test fails only on CI',
  matches: 2,
  words: 1,
  ...over,
})

const message = (over: Partial<SessionMessage> = {}): SessionMessage => ({
  seq: 0,
  role: 'user',
  text: 'why does the checkout test fail only on CI?',
  at: 1_700_000_000_000,
  ...over,
})

const twoHits = PastSessionsMessage.Searched({ hits: [hit(), hit({ session: other(), snippet: 'auth module rename', words: 2 })], indexing: false })

/** The first page of the open session: its messages, and the offset of the page after it. */
const firstPage = PastSessionsMessage.Loaded({ session: session(), messages: [message()], next: 50, append: false })

/** The page `offset: 50` asked for. */
const nextPage = PastSessionsMessage.Loaded({
  session: session(),
  messages: [message({ seq: 1, role: 'assistant', text: 'seed the flaky test' })],
  next: null,
  append: true,
})

describe('Settings › Past sessions: a session read belongs to the request that asked for it', () => {
  it.effect('a page for a session Back has closed stays out of the section', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      s.send(PastSessionsMessage.OpenedByUrl({ query: 'checkout', id: 'claude:abc' }))
        .expectExact(SearchSessions.make({ query: 'checkout' }), ShowSession.make({ id: 'claude:abc', offset: 0 }))
        .keepPending(SearchSessions.make({ query: 'checkout' }))
        .keepPending(ShowSession.make({ id: 'claude:abc', offset: 0 }))
        .resolve(SearchSessions, twoHits)
      // Back leaves the session: the address bar names the search alone, and no read replaces the one in flight.
      s.send(PastSessionsMessage.OpenedByUrl({ query: 'checkout', id: '' }))
        .expectExact(ShowSession.make({ id: 'claude:abc', offset: 0 }), SearchSessions.make({ query: 'checkout' }))
        .resolve(SearchSessions, twoHits)
      // The read the reader walked away from lands: nothing of it belongs to the section any more.
      s.resolve(ShowSession, firstPage)
      assert.strictEqual(s.model.open, '')
      assert.isNull(s.model.session)
      assert.deepEqual(s.model.messages, [])
      assert.isNull(s.model.more)
      assert.isFalse(s.model.busy)
    }),
  )

  it.effect('two Load more presses before the page lands ask for one page and append it once', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      s.send(PastSessionsMessage.OpenedByUrl({ query: 'checkout', id: 'claude:abc' }))
        .keepPending(SearchSessions.make({ query: 'checkout' }))
        .keepPending(ShowSession.make({ id: 'claude:abc', offset: 0 }))
        .resolve(SearchSessions, twoHits)
        .resolve(ShowSession, firstPage)
      // The first press asks for offset 50 and reserves it; a second press before that page lands would ask again.
      s.send(PastSessionsMessage.ClickedMore()).expectExact(ShowSession.make({ id: 'claude:abc', offset: 50 }))
      assert.strictEqual(s.model.more, 50)
      s.keepPending(ShowSession.make({ id: 'claude:abc', offset: 50 }))
      s.send(PastSessionsMessage.ClickedMore()).expectExact(ShowSession.make({ id: 'claude:abc', offset: 50 }))
      // The second press reserved the offset already on its way: one read of offset 50 ever ran.
      assert.lengthOf(s.interrupted, 0)
      assert.strictEqual(s.model.more, 50)
      s.resolve(ShowSession, nextPage)
      assert.deepEqual(
        s.model.messages.map(entry => entry.seq),
        [0, 1],
      )
      assert.isNull(s.model.next)
      assert.isNull(s.model.more)
      assert.isFalse(s.model.busy)
    }),
  )

  it.effect('a failure belongs to the session that asked for it, not to the section’s open one', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      s.send(PastSessionsMessage.OpenedByUrl({ query: 'checkout', id: 'claude:abc' }))
        .keepPending(SearchSessions.make({ query: 'checkout' }))
        .keepPending(ShowSession.make({ id: 'claude:abc', offset: 0 }))
        .resolve(SearchSessions, twoHits)
      // Back leaves the session, keeping its read alive: the failure that read still owes names a session nobody opened.
      s.send(PastSessionsMessage.OpenedByUrl({ query: 'checkout', id: '' }))
        .keepPending(ShowSession.make({ id: 'claude:abc', offset: 0 }))
        .resolve(SearchSessions, twoHits)
      s.resolve(ShowSession, PastSessionsMessage.DetailFailed({ id: 'claude:abc', message: 'SessionMissing: the raw file of claude:abc is gone' }))
      assert.strictEqual(s.model.error, '')
      assert.isFalse(s.model.busy)

      // The open session's own failure is the section's error, so a reader is told why the messages are not there.
      s.send(PastSessionsMessage.OpenedByUrl({ query: '', id: 'claude:abc' })).expectExact(ShowSession.make({ id: 'claude:abc', offset: 0 }))
      s.resolve(ShowSession, PastSessionsMessage.DetailFailed({ id: 'claude:abc', message: 'SessionMissing: the raw file of claude:abc is gone' }))
      assert.strictEqual(s.model.error, 'SessionMissing: the raw file of claude:abc is gone')
      assert.isFalse(s.model.busy)
    }),
  )
})
