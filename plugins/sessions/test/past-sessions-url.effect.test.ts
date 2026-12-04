// @vitest-environment happy-dom
import { assert, afterEach, describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { Effect } from 'effect'
import type { SessionSummary } from '../src/contracts.ts'
import { PastSessionsMessage, PastSessionsNoDeps, SearchSessions, ShowSession } from '../src/ui/past-sessions.ts'

/**
 * Settings › Past sessions owns its search and open session in the address bar as `p.past-sessions.q` and
 * `p.past-sessions.session` (`PluginUrl`): a link, a reload and Back are those again.
 */

/** The page's search, as the address bar holds it after the view answered. */
const search = () => globalThis.location.search

/** One archived session, as `sessions.show` answers it: the id is what the URL carries. */
const pastSession = (): SessionSummary => ({
  id: 'claude:abc',
  source: 'claude',
  title: 'Fix the flaky checkout test',
  cwd: '/home/me/project',
  startedAt: 1_700_000_000_000,
  updatedAt: 1_700_000_900_000,
  messages: 12,
  path: '/home/me/.claude/projects/project/abc.jsonl',
})

afterEach(() => {
  globalThis.history.replaceState(null, '', '/')
})

describe('Settings › Past sessions writes its search and open session to the URL', () => {
  it.effect('the past session a search opened, and Back on it', () =>
    Effect.gen(function* () {
      const panel = yield* Story.make(PastSessionsNoDeps, {})
      panel.send(PastSessionsMessage.TypedQuery({ value: 'pnpm' }))
      assert.include(search(), 'p.past-sessions.q=pnpm')
      panel.send(PastSessionsMessage.ClickedOpen({ id: 'claude:abc' })).expectExact(ShowSession.make({ id: 'claude:abc', offset: 0 }))
      assert.include(search(), 'p.past-sessions.session=claude%3Aabc')
      panel.resolve(ShowSession, PastSessionsMessage.Loaded({ session: pastSession(), messages: [], next: null, append: false }))
      // The same row again closes it, and the address bar names no session.
      panel.send(PastSessionsMessage.ClickedOpen({ id: 'claude:abc' }))
      assert.isFalse(search().includes('p.past-sessions.session='))
      assert.strictEqual(panel.model.open, '')

      // Back: the address bar names the session it named before, and that session is read again.
      panel
        .send(PastSessionsMessage.OpenedByUrl({ query: 'pnpm', id: 'codex:xyz' }))
        .expectExact(SearchSessions.make({ query: 'pnpm' }), ShowSession.make({ id: 'codex:xyz', offset: 0 }))
      panel
        .resolve(SearchSessions, PastSessionsMessage.Searched({ hits: [], indexing: false }))
        .resolve(ShowSession, PastSessionsMessage.Loaded({ session: pastSession(), messages: [], next: null, append: false }))
      assert.strictEqual(panel.model.open, 'codex:xyz')

      // A reload boots on the query and the session the URL names, and reads both.
      globalThis.history.replaceState(null, '', '/?p.past-sessions.q=pnpm&p.past-sessions.session=claude%3Aabc')
      const reloaded = yield* Story.make(PastSessionsNoDeps, {})
      assert.strictEqual(reloaded.model.query, 'pnpm')
      assert.strictEqual(reloaded.model.open, 'claude:abc')
      reloaded
        .resolve(SearchSessions, PastSessionsMessage.Searched({ hits: [], indexing: false }))
        .resolve(ShowSession, PastSessionsMessage.Loaded({ session: pastSession(), messages: [], next: null, append: false }))
    }),
  )
})
