import { assert, describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { Effect } from 'effect'
import type { SessionSummary } from '../src/contracts.ts'
import { PastSessionsMessage, PastSessionsNoDeps, pastSessionsUrl, SearchSessions, ShowSession } from '../src/ui/past-sessions.ts'

/**
 * Settings › Past sessions owns its search and open session in the address bar as `p.past-sessions.q` and
 * `p.past-sessions.session` (`PanelUrl`): a link, a reload and Back are those again.
 */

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

describe('Settings › Past sessions keeps its search and open session in the URL', () => {
  it.effect('the past session a search opened, and Back on it', () =>
    Effect.gen(function* () {
      const panel = yield* Story.make(PastSessionsNoDeps, {})
      panel.resolve(pastSessionsUrl.reading, pastSessionsUrl.defaults)
      panel
        .send(PastSessionsMessage.TypedQuery({ value: 'pnpm' }))
        .expectExact(pastSessionsUrl.save({ q: 'pnpm' }))
        .resolve(pastSessionsUrl.writing, undefined)
      panel
        .send(PastSessionsMessage.ClickedOpen({ id: 'claude:abc' }))
        .expectExact(ShowSession.make({ id: 'claude:abc', offset: 0 }), pastSessionsUrl.save({ session: 'claude:abc' }))
        .resolve(pastSessionsUrl.writing, undefined)
      panel.resolve(ShowSession, PastSessionsMessage.Loaded({ session: pastSession(), messages: [], next: null, append: false }))
      // The same row again closes it, and the address bar names no session.
      panel
        .send(PastSessionsMessage.ClickedOpen({ id: 'claude:abc' }))
        .expectExact(pastSessionsUrl.save({ session: '' }))
        .resolve(pastSessionsUrl.writing, undefined)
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
      const reloaded = yield* Story.make(PastSessionsNoDeps, {})
      reloaded.resolve(pastSessionsUrl.reading, { q: 'pnpm', session: 'claude:abc' })
      assert.strictEqual(reloaded.model.query, 'pnpm')
      assert.strictEqual(reloaded.model.open, 'claude:abc')
      reloaded
        .resolve(SearchSessions, PastSessionsMessage.Searched({ hits: [], indexing: false }))
        .resolve(ShowSession, PastSessionsMessage.Loaded({ session: pastSession(), messages: [], next: null, append: false }))
    }),
  )
})
