// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { SearchHit, SessionMessage, SessionSummary } from '../src/contracts.ts'
import { Effect } from 'effect'
import { AskConfirm, ImportSession, PastSessionsMessage, PastSessionsNoDeps, pastSessionsUrl, SearchSessions, ShowSession } from '../src/ui/past-sessions.ts'

/**
 * Settings › Past sessions (channel parity rank 7): the sessions of Claude Code, Codex, opencode and pi that
 * `sessions.search` ranks, one session read again with `sessions.show`, and `sessions.import` turning it into a real
 * notrecode thread behind a confirmation. Before this section the archive had a CLI and agent surface only, so a browser
 * could not reach a session it had recorded elsewhere. Two sessions keep the case small: the one opened must not be
 * confused with the one beside it.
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
  updatedAt: 1_700_001_000_000,
  messages: 4,
  path: '/home/me/.codex/sessions/xyz.jsonl',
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

const row = (id: string) => Locator.attr('data-session-hit', id)

describe('Settings › Past sessions on Effect UI', () => {
  it.effect('scene: a search lists the sessions it matched, with their source, title and snippet', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      s.type(Locator.attr('id', 'past-sessions-search'), 'checkout')
        .resolve(pastSessionsUrl.writing, undefined)
        .click(Locator.attr('data-action', 'search'))
        .expectExact(SearchSessions.make({ query: 'checkout' }))
        .resolve(SearchSessions, twoHits)
        .expect(row('claude:abc'))
        .toExist()
        .expect(Locator.attr('data-session-title', 'claude:abc'))
        .toHaveText('Fix the flaky checkout test')
        .expect(Locator.attr('data-session-snippet', 'claude:abc'))
        .toHaveText('the checkout test fails only on CI')
        .expect(Locator.attr('data-session-source', 'claude'))
        .toHaveText('claude')
        .expect(row('codex:xyz'))
        .toExist()
        .expect(Locator.attr('data-session-title', 'codex:xyz'))
        .toHaveText('Rename the auth module')
        // Nothing is open and nothing is imported by a search.
        .expect(Locator.attr('data-session-detail', 'claude:abc'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: opening a session shows its messages, and only that session', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      s.type(Locator.attr('id', 'past-sessions-search'), 'checkout')
        .resolve(pastSessionsUrl.writing, undefined)
        .click(Locator.attr('data-action', 'search'))
        .resolve(SearchSessions, twoHits)
        .click(Locator.attr('data-session-open', 'claude:abc'))
        .resolve(pastSessionsUrl.writing, undefined)
        .expectExact(ShowSession.make({ id: 'claude:abc', offset: 0 }))
        .resolve(
          ShowSession,
          PastSessionsMessage.Loaded({
            session: session(),
            messages: [message(), message({ seq: 1, role: 'assistant', text: 'a fixed seed would tell you' })],
            next: null,
            append: false,
          }),
        )
        .expect(Locator.attr('data-session-detail', 'claude:abc'))
        .toExist()
        .expect(Locator.attr('data-session-detail', 'codex:xyz'))
        .toBeAbsent()
        .expect(Locator.attr('data-session-role', '1'))
        .toHaveText('assistant')
        .expect(Locator.attr('data-session-text', '1'))
        .toHaveText('a fixed seed would tell you')
        // The open session is closed by the same row, leaving the list.
        .click(Locator.attr('data-session-open', 'claude:abc'))
        .resolve(pastSessionsUrl.writing, undefined)
        .expect(Locator.attr('data-session-detail', 'claude:abc'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: importing one session asks first, then names the thread it made', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      s.type(Locator.attr('id', 'past-sessions-search'), 'checkout')
        .resolve(pastSessionsUrl.writing, undefined)
        .click(Locator.attr('data-action', 'search'))
        .resolve(SearchSessions, twoHits)
        .click(Locator.attr('data-session-open', 'claude:abc'))
        .resolve(pastSessionsUrl.writing, undefined)
        .expectExact(ShowSession.make({ id: 'claude:abc', offset: 0 }))
        .resolve(ShowSession, PastSessionsMessage.Loaded({ session: session(), messages: [message()], next: null, append: false }))
        // Import is the one write this section has, and it asks a person first, in the page dialog.
        .click(Locator.attr('data-session-action', 'import'))
        .expectHas(
          AskConfirm.make({
            title: 'Import “Fix the flaky checkout test” as a thread?',
            body: 'Its messages become a notrecode thread, its tool calls and results as typed parts, redacted; its raw file stays as it is.',
            confirmLabel: 'Import',
            danger: false,
          }),
        )
        .resolve(AskConfirm, PastSessionsMessage.Confirmed())
        .expectExact(ImportSession.make({ id: 'claude:abc' }))
        .resolve(ImportSession, PastSessionsMessage.Imported({ threadId: 'imported:abc', title: 'Fix the flaky checkout test' }))
        .expect(Locator.attr('id', 'past-sessions-notice'))
        .toHaveText('Imported “Fix the flaky checkout test” as a thread. It is in the thread list.')
    }),
  )

  it.effect('scene: a page with no search yet says where sessions come from, and a failure is an alert', () =>
    Effect.gen(function* () {
      const fresh = yield* HtmlScene.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      fresh.expect(Locator.attr('id', 'past-sessions-empty')).toHaveText('No search yet.')

      // A search that matched nothing is not the same as a search nobody ran.
      const none = yield* HtmlScene.make(PastSessionsNoDeps, {}).pipe(Effect.map(s => s.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)))
      none
        .type(Locator.attr('id', 'past-sessions-search'), 'nothing-matches')
        .resolve(pastSessionsUrl.writing, undefined)
        .click(Locator.attr('data-action', 'search'))
        .expectExact(SearchSessions.make({ query: 'nothing-matches' }))
        .resolve(SearchSessions, PastSessionsMessage.Searched({ hits: [], indexing: false }))
        .expect(Locator.attr('id', 'past-sessions-none'))
        .toHaveText('No session matches “nothing-matches”.')
        .expect(Locator.attr('id', 'past-sessions-empty'))
        .toBeAbsent()

      // A failed read knows nothing about the archive: the alert says why, and no empty state claims there is none.
      const failed = yield* HtmlScene.make(PastSessionsNoDeps, {})
      failed
        .resolve(pastSessionsUrl.reading, { q: 'nothing-matches', session: '' })
        .resolve(SearchSessions, PastSessionsMessage.Failed({ message: 'SessionSourceDisabled: claude is not enabled' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('SessionSourceDisabled: claude is not enabled')
        .expect(Locator.attr('id', 'past-sessions-empty'))
        .toBeAbsent()
      assert.lengthOf(failed.all(row('claude:abc')), 0)
    }),
  )
})
