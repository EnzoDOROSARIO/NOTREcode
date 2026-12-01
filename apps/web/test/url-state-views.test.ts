// @vitest-environment happy-dom
import { assert, afterEach, describe, it, vi } from '@effect/vitest'
import type { Command, Component } from '@effect/ui'
import { BacklogMessage, ChromeParts } from '../src/web/shell/chrome-parts.ts'
import { SettingsSectionsMessage, SettingsSectionsPart } from '../src/web/shell/settings-sections-part.ts'
import { bootModel } from './fixtures/shell-root.ts'
import { Story } from '@effect/ui/testing'
import { Effect } from 'effect'
import { LoadThreadsPage, ReadClock, SearchThreads, ThreadListMessage, ThreadListNoDeps } from '../src/web/views/thread-list-component.ts'
import { LoadUsage, UsageMessage, UsageNoDeps } from '../src/web/views/usage-component.ts'
import { DiscoverMessage, DiscoverNoDeps, LoadCatalog, LoadSteps } from '../src/web/views/discover-component.ts'
import { LoadPlugins as DiscoverLoadPlugins } from '../src/web/views/discover-component.ts'
import { LoadPluginDetail, LoadPlugins, PluginManagerMessage, PluginManagerNoDeps } from '../src/web/views/plugin-manager-component.ts'
import { ConfigMessage, ConfigNoDeps, LoadConfig } from '../src/web/views/config-component.ts'
import { PageUrl } from '../src/web/url-state.ts'
import { LoadTraces, OpenTrace, TracesMessage, TracesNoDeps } from '../src/web/views/traces-component.ts'
import { LoadTeam, TeamMessage, TeamNoDeps } from '../src/web/views/islands/team-component.ts'
import { LoadNotes, MemoryMessage, MemoryNoDeps, Search as SearchNotes } from '../src/web/views/islands/memory-component.ts'
import { ActivityMessage, ActivityNoDeps, LoadActivity } from '../src/web/views/islands/activity-component.ts'
import { LoadHistory, LoadTriggers, TriggersMessage, TriggersNoDeps } from '../src/web/views/islands/triggers-component.ts'
import { PastSessionsMessage, PastSessionsNoDeps, SearchSessions, ShowSession } from '../src/web/views/islands/past-sessions-component.ts'
import type { SessionSummary } from '@maocode/sessions/contracts'

/**
 * Every view that owns a shareable choice writes it to the address bar, through `PageUrl`: this drives each view's own
 * update with the message its control sends and reads the URL back, so a view that keeps the choice to itself (model
 * only, URL unchanged) fails here instead of breaking shareable links, reload and Back/Forward in the browser.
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

/** Runs the Commands a shell part returned, as the root does: the URL writes are theirs. */
const ran = <M, Step extends { readonly commands: ReadonlyArray<Command.Command<M | Component.Noop>> }>(step: Step): Step => {
  for (const command of step.commands) if (command._tag === 'Effect') Effect.runSync(command.effect)
  return step
}

afterEach(() => {
  vi.useRealTimers()
  globalThis.history.replaceState(null, '', '/')
})

describe('a view writes the choice it owns to the URL', () => {
  it.effect('the thread list sort and filter', () =>
    Effect.gen(function* () {
      const list = yield* Story.make(ThreadListNoDeps, {})
      list.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [], next: null, append: false }))
      list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
      list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
      list.send(ThreadListMessage.ChoseSort({ sort: 'title' }))
      assert.include(search(), 'sort=title')
      list.send(ThreadListMessage.ChoseFilter({ filter: 'unread' }))
      assert.include(search(), 'filter=unread')
      list.send(ThreadListMessage.ChoseSort({ sort: 'recent' }))
      assert.isFalse(search().includes('sort='))
    }),
  )

  it.effect('the thread list search, once typing stops', () =>
    Effect.gen(function* () {
      const list = yield* Story.make(ThreadListNoDeps, {})
      list.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [], next: null, append: false }))
      list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
      list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
      vi.useFakeTimers()
      list.send(ThreadListMessage.TypedQuery({ value: 'release notes' }))
      assert.isFalse(search().includes('q='))
      vi.advanceTimersByTime(400)
      assert.include(search(), 'q=release+notes')
      list.resolve(SearchThreads, ThreadListMessage.FoundHits({ hits: [] }))
      list.send(ThreadListMessage.ClearedQuery())
      assert.isFalse(search().includes('q='))
    }),
  )

  it.effect('the usage chart, and Back moving its window and breakdown', () =>
    Effect.gen(function* () {
      const chart = yield* Story.make(UsageNoDeps, {})
      const loaded = (by: 'provider' | 'account', range: '7d' | '30d') => UsageMessage.SucceededLoadUsage({ by, range, groups: [], titles: {}, now: 0 })
      chart.resolve(LoadUsage, loaded('provider', '7d'))
      chart.send(UsageMessage.ChoseRange({ range: '30d' }))
      chart.resolve(LoadUsage, loaded('provider', '30d'))
      assert.include(search(), 'usageRange=30d')
      chart.send(UsageMessage.ChoseBreakdown({ by: 'account' }))
      chart.resolve(LoadUsage, loaded('account', '30d'))
      assert.include(search(), 'usageBy=account')

      // Back: the address bar names the last window again, and the chart follows it without another choice.
      globalThis.history.replaceState(null, '', '/?usageRange=30d')
      chart.send(UsageMessage.UrlState({ by: 'provider', range: '30d' }))
      assert.strictEqual(chart.model.by, 'provider')
      assert.strictEqual(chart.model.range, '30d')
      chart.resolve(LoadUsage, loaded('provider', '30d'))
    }),
  )

  it.effect('the plugin page Discover has open, and Back closing it again', () =>
    Effect.gen(function* () {
      const panel = yield* Story.make(DiscoverNoDeps, {})
      panel
        .resolve(DiscoverLoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [] }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
        .resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app.' }))
      panel.send(DiscoverMessage.Selected({ id: 'goals' }))
      assert.include(search(), 'discover=goals')

      // Back: the address bar names the list again, and the panel follows it without another click.
      globalThis.history.replaceState(null, '', '/')
      panel.send(DiscoverMessage.OpenedByUrl({ id: '' }))
      assert.isNull(panel.model.selected)

      // A reload boots on the URL: the plugin page it names is open without a click.
      globalThis.history.replaceState(null, '', '/?discover=backlog')
      const reloaded = yield* Story.make(DiscoverNoDeps, {})
      reloaded
        .resolve(DiscoverLoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [] }))
        .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
        .resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app.' }))
      assert.strictEqual(reloaded.model.selected, 'backlog')
    }),
  )

  it.effect('the plugin search and the plugin sheet Settings › Plugins has open', () =>
    Effect.gen(function* () {
      const manager = yield* Story.make(PluginManagerNoDeps, {})
      manager.resolve(LoadPlugins, PluginManagerMessage.Loaded({ plugins: [], packs: [] }))
      manager.send(PluginManagerMessage.Typed({ value: 'git' }))
      assert.include(search(), 'pluginsQ=git')
      manager
        .send(PluginManagerMessage.Opened({ id: 'goals' }))
        .expectExact(LoadPluginDetail.make({ id: 'goals' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.Failed({ message: 'Disconnected: retry' }))
      assert.include(search(), 'plugin=goals')

      // Back: the address bar names the closed sheet again, and the search it kept is still there.
      globalThis.history.replaceState(null, '', '/?pluginsQ=git')
      manager.send(PluginManagerMessage.OpenedByUrl({ query: 'git', id: '' }))
      assert.strictEqual(manager.model.selected, '')
      assert.strictEqual(manager.model.query, 'git')

      // A reload boots on the search and the sheet the URL names.
      globalThis.history.replaceState(null, '', '/?pluginsQ=git&plugin=goals')
      const reloaded = yield* Story.make(PluginManagerNoDeps, {})
      reloaded
        .resolve(LoadPlugins, PluginManagerMessage.Loaded({ plugins: [], packs: [] }))
        .resolve(LoadPluginDetail, PluginManagerMessage.Failed({ message: 'Disconnected: retry' }))
      assert.strictEqual(reloaded.model.query, 'git')
      assert.strictEqual(reloaded.model.selected, 'goals')
    }),
  )

  it.effect('the config search and its modified-only filter, and Back moving them', () =>
    Effect.gen(function* () {
      const config = yield* Story.make(ConfigNoDeps, {})
      config.resolve(LoadConfig, ConfigMessage.Loaded({ plugins: [], settings: [] }))
      config.send(ConfigMessage.Typed({ value: 'memory' }))
      assert.include(search(), 'configQ=memory')
      config.send(ConfigMessage.ToggledModified())
      assert.include(search(), 'configOnly=1')
      assert.isTrue(config.model.modifiedOnly)

      // Back: the address bar names the search before the filter, and the panel is that search again.
      globalThis.history.replaceState(null, '', '/?configQ=memory')
      config.send(ConfigMessage.FilteredByUrl({ query: 'memory', modifiedOnly: false }))
      assert.isFalse(config.model.modifiedOnly)
      assert.strictEqual(config.model.query, 'memory')

      // A reload boots on the URL it names.
      globalThis.history.replaceState(null, '', '/?configQ=memory&configOnly=1')
      const reloaded = yield* Story.make(ConfigNoDeps, {})
      reloaded.resolve(LoadConfig, ConfigMessage.Loaded({ plugins: [], settings: [] }))
      assert.strictEqual(reloaded.model.query, 'memory')
      assert.isTrue(reloaded.model.modifiedOnly)
    }),
  )

  it.effect('the trace Settings › Traces has open, and Back closing it', () =>
    Effect.gen(function* () {
      const traces = yield* Story.make(TracesNoDeps, {})
      traces.resolve(LoadTraces, TracesMessage.Loaded({ traces: [] }))
      traces.send(TracesMessage.Opened({ traceId: 'tr-1' })).expectExact(OpenTrace.make({ traceId: 'tr-1' }))
      traces.resolve(OpenTrace, TracesMessage.Failed({ message: 'Disconnected: retry' }))
      assert.include(search(), 'trace=tr-1')

      // Back: the address bar names the list again, and the panel follows it without another click.
      globalThis.history.replaceState(null, '', '/')
      traces.send(TracesMessage.OpenedByUrl({ traceId: '' }))
      assert.isNull(traces.model.selected)

      // A reload boots on the URL it names: the waterfall loads with the list.
      globalThis.history.replaceState(null, '', '/?trace=tr-1')
      const reloaded = yield* Story.make(TracesNoDeps, {})
      reloaded
        .resolve(LoadTraces, TracesMessage.Loaded({ traces: [] }))
        .expectExact(OpenTrace.make({ traceId: 'tr-1' }))
        .resolve(OpenTrace, TracesMessage.Failed({ message: 'Disconnected: retry' }))
      assert.isFalse(reloaded.model.busy)
    }),
  )

  it.effect('the trace list’s two filters are the URL’s, and a status it cannot decode is every trace', () =>
    Effect.gen(function* () {
      // The page declares both parameters, so a link that narrows the list carries them beside every other one.
      assert.deepStrictEqual(PageUrl.decode('?traceStatus=error&traceOp=thread.send'), {
        ...PageUrl.initial,
        traceStatus: 'error',
        traceOp: 'thread.send',
      })
      // A value this build does not know is the default: a link opens the list rather than failing on it.
      assert.deepStrictEqual(PageUrl.decode('?traceStatus=bogus&traceOp='), PageUrl.initial)

      // And the list boots on what the link names, without asking the person again.
      globalThis.history.replaceState(null, '', '/?traceStatus=error&traceOp=thread.send')
      const narrowed = yield* Story.make(TracesNoDeps, {})
      narrowed.resolve(LoadTraces, TracesMessage.Loaded({ traces: [] }))
      assert.strictEqual(narrowed.model.status, 'error')
      assert.strictEqual(narrowed.model.operation, 'thread.send')
    }),
  )

  it.effect('the teammate whose rows Settings › Team shows, and Back widening them again', () =>
    Effect.gen(function* () {
      const feed = yield* Story.make(TeamNoDeps, {})
      feed.resolve(LoadTeam, TeamMessage.Loaded({ teams: [], rows: [], problems: [] }))
      feed.send(TeamMessage.ClickedFilter({ owner: 'agent:reviewer' }))
      // The island owns the parameters it keeps (`PluginUrl`, `p.team.owner`), so they are not the page's own: two
      // panels of the same kind read the same names without the page carrying a second copy of them.
      assert.include(search(), 'p.team.owner=agent%3Areviewer')
      assert.isFalse(search().includes('teamOwner'), 'the page keeps no page-global owner filter')
      assert.strictEqual(feed.model.filter, 'agent:reviewer')

      // Back: every teammate's rows again.
      globalThis.history.replaceState(null, '', '/')
      feed.send(TeamMessage.FilteredByUrl({ owner: '' }))
      assert.strictEqual(feed.model.filter, '')

      // A reload boots on the owner the URL names.
      globalThis.history.replaceState(null, '', '/?p.team.owner=agent%3Areviewer')
      const reloaded = yield* Story.make(TeamNoDeps, {})
      reloaded.resolve(LoadTeam, TeamMessage.Loaded({ teams: [], rows: [], problems: [] }))
      assert.strictEqual(reloaded.model.filter, 'agent:reviewer')
    }),
  )

  it.effect('the team Settings › Team shows, and Back closing it again', () =>
    Effect.gen(function* () {
      const other = 'mao://zowner/team/t2'
      const feed = yield* Story.make(TeamNoDeps, {})
      feed.resolve(LoadTeam, TeamMessage.Loaded({ teams: [], rows: [], problems: [] })).send(TeamMessage.ClickedTeam({ team: other }))
      assert.include(search(), `p.team.picked=${encodeURIComponent(other)}`)
      assert.strictEqual(new URLSearchParams(search()).get('team'), null, 'the page keeps no page-global team')
      assert.strictEqual(feed.model.selected, other)

      // Back: the address bar names no team again.
      globalThis.history.replaceState(null, '', '/')
      feed.send(TeamMessage.FilteredByUrl({ owner: '' }))
      assert.strictEqual(feed.model.selected, '')

      // A reload boots on the team the URL names.
      globalThis.history.replaceState(null, '', `/?p.team.picked=${encodeURIComponent(other)}`)
      const reloaded = yield* Story.make(TeamNoDeps, {})
      reloaded.resolve(LoadTeam, TeamMessage.Loaded({ teams: [], rows: [], problems: [] }))
      assert.strictEqual(reloaded.model.selected, other)
      globalThis.history.replaceState(null, '', '/')
    }),
  )

  it.effect('the memory search, and Back clearing its hits', () =>
    Effect.gen(function* () {
      const memory = yield* Story.make(MemoryNoDeps, {})
      memory.resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
      memory.send(MemoryMessage.TypedQuery({ value: 'release notes' }))
      assert.include(search(), 'memoryQ=release+notes')

      // Back: the address bar names no search, and the list is shown again.
      globalThis.history.replaceState(null, '', '/')
      memory.send(MemoryMessage.SearchedByUrl({ value: '' }))
      assert.strictEqual(memory.model.query, '')
      assert.isNull(memory.model.hits)

      // A reload boots on the search the URL names: its answers load with the notes.
      globalThis.history.replaceState(null, '', '/?memoryQ=release+notes')
      const reloaded = yield* Story.make(MemoryNoDeps, {})
      reloaded
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .expectExact(SearchNotes.make({ query: 'release notes' }))
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'release notes', hits: [] }))
      assert.strictEqual(reloaded.model.query, 'release notes')
      assert.isFalse(reloaded.model.busy)
    }),
  )

  it.effect('the activity chips and the open entry, and Back restoring the ones before', () =>
    Effect.gen(function* () {
      const panel = yield* Story.make(ActivityNoDeps, {})
      panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
      panel.send(ActivityMessage.ClickedSince({ since: '2h' })).expectExact(LoadActivity.make({ since: '2h', level: '', kinds: [] }))
      panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
      assert.include(search(), 'activitySince=2h')
      panel.send(ActivityMessage.ClickedLevel({ level: 'error' })).expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: [] }))
      panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
      panel.send(ActivityMessage.ToggledKind({ kind: 'run' })).expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: ['run'] }))
      panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
      assert.include(search(), 'activityKinds=run')
      panel.send(ActivityMessage.ClickedEntry({ id: 'run:r1' }))
      assert.include(search(), 'activityEntry=run%3Ar1')

      // Back: the address bar names the window and level before the kind chip, and the panel is those again.
      globalThis.history.replaceState(null, '', '/?activitySince=2h&activityLevel=error')
      panel
        .send(ActivityMessage.FilteredByUrl({ since: '2h', level: 'error', kinds: [], entry: '' }))
        .expectExact(LoadActivity.make({ since: '2h', level: 'error', kinds: [] }))
      panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
      assert.deepStrictEqual(panel.model.kindsFilter, [])
      assert.strictEqual(panel.model.expanded, '')

      // A reload boots on the URL it names: the window, the level, the kind set and the open entry.
      globalThis.history.replaceState(null, '', '/?activitySince=7d&activityLevel=warn&activityKinds=run%2Chealth&activityEntry=run%3Ar1')
      const reloaded = yield* Story.make(ActivityNoDeps, {})
      reloaded.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
      assert.strictEqual(reloaded.model.since, '7d')
      assert.strictEqual(reloaded.model.level, 'warn')
      assert.deepStrictEqual(reloaded.model.kindsFilter, ['run', 'health'])
      assert.strictEqual(reloaded.model.expanded, 'run:r1')
    }),
  )

  it.effect('the trigger whose history is open, and Back closing it', () =>
    Effect.gen(function* () {
      const panel = yield* Story.make(TriggersNoDeps, {})
      panel.resolve(LoadTriggers, TriggersMessage.Loaded({ triggers: [] }))
      panel.send(TriggersMessage.ClickedHistory({ id: 't-wait' })).expectExact(LoadHistory.make({ id: 't-wait' }))
      assert.include(search(), 'trigger=t-wait')
      panel.resolve(LoadHistory, TriggersMessage.LoadedHistory({ id: 't-wait', fires: [] }))
      // The same row again closes it, and the address bar names no trigger.
      panel.send(TriggersMessage.ClickedHistory({ id: 't-wait' }))
      assert.isFalse(search().includes('trigger='))

      // Back: the address bar names the trigger it named before, and that history is read again.
      panel.send(TriggersMessage.OpenedByUrl({ id: 't-nightly' })).expectExact(LoadHistory.make({ id: 't-nightly' }))
      panel.resolve(LoadHistory, TriggersMessage.LoadedHistory({ id: 't-nightly', fires: [] }))
      panel.send(TriggersMessage.OpenedByUrl({ id: '' }))
      assert.strictEqual(panel.model.open, '')

      // A reload boots on the trigger the URL names, and reads its history with the list.
      globalThis.history.replaceState(null, '', '/?trigger=t-wait')
      const reloaded = yield* Story.make(TriggersNoDeps, {})
      reloaded.resolve(LoadTriggers, TriggersMessage.Loaded({ triggers: [] })).expectExact(LoadHistory.make({ id: 't-wait' }))
      reloaded.resolve(LoadHistory, TriggersMessage.LoadedHistory({ id: 't-wait', fires: [] }))
      assert.strictEqual(reloaded.model.open, 't-wait')
    }),
  )

  it.effect('the past session a search opened, and Back on it', () =>
    Effect.gen(function* () {
      const panel = yield* Story.make(PastSessionsNoDeps, {})
      panel.send(PastSessionsMessage.TypedQuery({ value: 'pnpm' }))
      assert.include(search(), 'sessionQ=pnpm')
      panel.send(PastSessionsMessage.ClickedOpen({ id: 'claude:abc' })).expectExact(ShowSession.make({ id: 'claude:abc', offset: 0 }))
      assert.include(search(), 'session=claude%3Aabc')
      panel.resolve(ShowSession, PastSessionsMessage.Loaded({ session: pastSession(), messages: [], next: null, append: false }))
      // The same row again closes it, and the address bar names no session.
      panel.send(PastSessionsMessage.ClickedOpen({ id: 'claude:abc' }))
      assert.isFalse(search().includes('session='))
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
      globalThis.history.replaceState(null, '', '/?sessionQ=pnpm&session=claude%3Aabc')
      const reloaded = yield* Story.make(PastSessionsNoDeps, {})
      assert.strictEqual(reloaded.model.query, 'pnpm')
      assert.strictEqual(reloaded.model.open, 'claude:abc')
      reloaded
        .resolve(SearchSessions, PastSessionsMessage.Searched({ hits: [], indexing: false }))
        .resolve(ShowSession, PastSessionsMessage.Loaded({ session: pastSession(), messages: [], next: null, append: false }))
    }),
  )

  it('the Settings list filter, the section it narrows to, and the same filter from the address bar', () => {
    const open = { query: '', focused: '', pushed: false }
    const filtered = ran(SettingsSectionsPart.update(open, SettingsSectionsMessage.Filtered({ value: 'usage' })))
    assert.strictEqual(filtered.model.query, 'usage')
    assert.include(search(), 'settingsQ=usage')
    // Back: the address bar names the whole list again, and the list is that filter again.
    globalThis.history.replaceState(null, '', '/')
    const restored = ran(SettingsSectionsPart.update(filtered.model, SettingsSectionsMessage.UrlState({ value: '' })))
    assert.strictEqual(restored.model.query, '')
    assert.isFalse(search().includes('settingsQ='))
  })

  it('the board being open, and its close', () => {
    ran(ChromeParts.backlogUpdate({ open: false }, BacklogMessage.Opened()))
    assert.include(search(), 'board=1')
    ran(ChromeParts.backlogUpdate({ open: true }, BacklogMessage.Closed()))
    assert.isFalse(search().includes('board='))
  })

  it('the Settings section a link names, restored when the page boots on that URL', () => {
    assert.strictEqual(bootModel('settings=usage').settingsTab, 'usage')
    assert.strictEqual(bootModel('settings=island%3Ahealth').settingsTab, 'island:health')
    assert.strictEqual(bootModel().settingsTab, 'general', 'no parameter, the default section')
  })
})
