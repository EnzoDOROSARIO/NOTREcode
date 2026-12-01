// @vitest-environment happy-dom
import { assert, afterEach, describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { Effect, type Scope } from 'effect'
import { bootModel } from './fixtures/shell-root.ts'
import { PageUrl } from '../src/web/url-state.ts'
import { LoadThreadsPage, ReadClock, ThreadListMessage, ThreadListNoDeps } from '../src/web/views/thread-list-component.ts'
import { BacklogMessage, BacklogNoDeps, LoadBoard } from '../src/web/views/backlog-component.ts'
import { LoadUsage, UsageMessage, UsageNoDeps } from '../src/web/views/usage-component.ts'
import { SettingsSectionsMessage, type SettingsSectionsModel, SettingsSectionsPart } from '../src/web/shell/settings-sections-part.ts'
import { ConfigMessage, ConfigNoDeps, LoadConfig } from '../src/web/views/config-component.ts'
import { LoadPlugins, PluginManagerMessage, PluginManagerNoDeps } from '../src/web/views/plugin-manager-component.ts'
import { DiscoverMessage, DiscoverNoDeps, LoadCatalog, LoadSteps, LoadPlugins as DiscoverLoadPlugins } from '../src/web/views/discover-component.ts'
import { LoadTraces, OpenTrace, TracesMessage, TracesNoDeps } from '../src/web/views/traces-component.ts'
import { LoadTeam, TeamMessage, TeamNoDeps } from '../src/web/views/islands/team-component.ts'
import { LoadNotes, MemoryMessage, MemoryNoDeps, Search as SearchNotes } from '../src/web/views/islands/memory-component.ts'
import { ActivityMessage, ActivityNoDeps, LoadActivity } from '../src/web/views/islands/activity-component.ts'
import { LoadSkills, SkillsMessage, SkillsNoDeps } from '../src/web/views/islands/skills-component.ts'

/**
 * Golden rule 8 of "writing plugins": a shareable filter, sort or search is the URL's, so a link carries it and a reload,
 * Back and Forward land on the same view. Each surface of the web app answers the same four questions in this one table —
 * does its own control write the choice, does a fresh instance on that search draw it, does Back drop it, does Forward
 * find it again — and a surface that keeps a choice to itself fails on its own row instead of only in the browser.
 *
 * Back and Forward are the address bar naming an earlier or later entry and the surface's `popstate` handler delivering
 * it (`Subscription.make('…Url', …)` in each view): the table hands the surface exactly the message that handler sends.
 */

/** Where a link lands: the whole page, the board, or one Settings section a surface is drawn in. */
type Placement = { readonly _tag: 'page' } | { readonly _tag: 'board' } | { readonly _tag: 'section'; readonly value: string }

/**
 * One surface's evidence. `chosen` is the choice as the URL carries it — the empty string is the surface's default — so
 * the runner asserts the same three states for every surface without knowing which field it reads.
 */
interface Surface {
  readonly surface: string
  /** The parameter this surface keeps its choice in. */
  readonly key: string
  /** The choice its own control makes: not the default, so only the URL can carry it. */
  readonly pick: string
  readonly placement: Placement
  /** A fresh instance on the address bar as it stands, with the reads a boot makes answered: the reload path. */
  readonly open: () => Effect.Effect<void, never, Scope.Scope>
  /** The choice through the surface's own control, as a click or a keystroke sends it. */
  readonly choose: () => Effect.Effect<void>
  /** The address bar's current state, delivered the way the surface's `popstate` handler delivers it. */
  readonly readUrl: () => Effect.Effect<void>
  /** What the surface draws from. */
  readonly chosen: () => string
}

/** The address bar's search, as `PageUrl` reads it. */
const search = () => globalThis.location.search

/** The value the address bar carries for one parameter: `''` when it names none, which is the default. */
const parameter = (name: string) => new URLSearchParams(search()).get(name) ?? ''

/** The address bar moved to an entry: what Back and Forward do before the surface hears about it. */
const goTo = (entry: string) => globalThis.history.replaceState(null, '', entry === '' ? '/' : `/${entry}`)

/** One archived trace, as `traces.get` answers it: only the id matters to the URL. */
const trace = {
  traceId: 'tr-1',
  name: 'op thread.send',
  operationId: null,
  startedAt: 0,
  durationMs: 1,
  spans: 0,
  errors: 0,
  correlationId: null,
  thread: null,
  runId: null,
  planIdentity: null,
  tree: [],
}

/** The thread list: its own choice is the filter, and its search and sort ride the same URL. */
const threadList = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'the thread list',
    key: 'filter',
    pick: 'unread',
    placement: { _tag: 'page' },
    open: () =>
      Effect.gen(function* () {
        let list = yield* Story.make(ThreadListNoDeps, {})
        list = list.resolve(LoadThreadsPage, ThreadListMessage.ReceivedPage({ threads: [], next: null, append: false }))
        list = list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
        list = list.resolve(ReadClock, ThreadListMessage.Ticked({ now: 0 }))
        choose = () => {
          list = list.send(ThreadListMessage.ChoseFilter({ filter: 'unread' }))
        }
        readUrl = () => {
          list = list.send(ThreadListMessage.UrlState(PageUrl.read()))
        }
        chosen = () => (list.model.filter === 'all' ? '' : list.model.filter)
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** The board: which cards it draws, narrowed to the ones a person has to answer. */
const board = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'the board',
    key: 'boardFilter',
    pick: 'attention',
    placement: { _tag: 'board' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(BacklogNoDeps, {})
        panel = panel.resolve(LoadBoard, BacklogMessage.Loaded({ columns: [], items: [] }))
        choose = () => {
          panel = panel.send(BacklogMessage.Filtered({ filter: 'attention' }))
        }
        readUrl = () => {
          panel = panel.send(BacklogMessage.UrlFilterChanged({ filter: PageUrl.read().boardFilter }))
        }
        chosen = () => (panel.model.filter === 'all' ? '' : panel.model.filter)
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Usage: the window its chart covers. */
const usage = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  const loaded = (by: 'provider' | 'account', range: '7d' | '30d') => UsageMessage.SucceededLoadUsage({ by, range, groups: [], titles: {}, now: 0 })
  return {
    surface: 'Settings › Usage',
    key: 'usageRange',
    pick: '30d',
    placement: { _tag: 'section', value: 'usage' },
    open: () =>
      Effect.gen(function* () {
        let chart = yield* Story.make(UsageNoDeps, {})
        const url = PageUrl.read()
        chart = chart.resolve(LoadUsage, loaded(url.usageBy === 'account' ? 'account' : 'provider', url.usageRange === '30d' ? '30d' : '7d'))
        choose = () => {
          chart = chart.send(UsageMessage.ChoseRange({ range: '30d' }))
          chart = chart.resolve(LoadUsage, loaded('provider', '30d'))
        }
        // The chart asks again only when the address bar names a different window or breakdown.
        readUrl = () => {
          const url = PageUrl.read()
          const asked = url.usageBy !== chart.model.by || url.usageRange !== chart.model.range
          chart = chart.send(UsageMessage.UrlState({ by: url.usageBy, range: url.usageRange }))
          if (asked) chart = chart.resolve(LoadUsage, loaded(url.usageBy === 'account' ? 'account' : 'provider', url.usageRange === '30d' ? '30d' : '7d'))
        }
        chosen = () => (chart.model.range === '7d' ? '' : chart.model.range)
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** The Settings section list: its own filter narrows the list, and the section it opens is the same URL's. */
const settingsSections = (): Surface => {
  let live: SettingsSectionsModel = { query: '', focused: '', pushed: false }
  return {
    surface: 'the Settings list',
    key: 'settingsQ',
    pick: 'usage',
    placement: { _tag: 'section', value: 'usage' },
    open: () =>
      Effect.sync(() => {
        // A reload: the list reads `settingsQ` when it mounts (`init` in `shell/settings-sections-part.ts`).
        live = { query: PageUrl.read().settingsQ, focused: '', pushed: false }
      }),
    choose: () =>
      Effect.sync(() => {
        const next = SettingsSectionsPart.update(live, SettingsSectionsMessage.Filtered({ value: 'usage' }))
        // The part writes the filter through its own Command, as the root runs it.
        for (const command of next.commands) if (command._tag === 'Effect') Effect.runSync(command.effect)
        live = next.model
      }),
    readUrl: () =>
      Effect.sync(() => {
        live = SettingsSectionsPart.update(live, SettingsSectionsMessage.UrlState({ value: PageUrl.read().settingsQ })).model
      }),
    chosen: () => live.query,
  }
}

/** Settings › General (the config panel): its search and its modified-only switch. */
const config = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'Settings › General',
    key: 'configQ',
    pick: 'memory',
    placement: { _tag: 'section', value: 'general' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(ConfigNoDeps, {})
        panel = panel.resolve(LoadConfig, ConfigMessage.Loaded({ plugins: [], settings: [] }))
        choose = () => {
          panel = panel.send(ConfigMessage.Typed({ value: 'memory' }))
        }
        readUrl = () => {
          panel = panel.send(ConfigMessage.FilteredByUrl({ query: PageUrl.read().configQ, modifiedOnly: PageUrl.read().configOnly }))
        }
        chosen = () => panel.model.query
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Plugins: its search over the installed plugins. */
const plugins = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'Settings › Plugins',
    key: 'pluginsQ',
    pick: 'git',
    placement: { _tag: 'section', value: 'plugins' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(PluginManagerNoDeps, {})
        panel = panel.resolve(LoadPlugins, PluginManagerMessage.Loaded({ plugins: [], packs: [] }))
        choose = () => {
          panel = panel.send(PluginManagerMessage.Typed({ value: 'git' }))
        }
        readUrl = () => {
          panel = panel.send(PluginManagerMessage.OpenedByUrl({ query: PageUrl.read().pluginsQ, id: PageUrl.read().plugin }))
        }
        chosen = () => panel.model.query
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Discover: the plugin page it has open. */
const discover = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'Settings › Discover',
    key: 'discover',
    pick: 'goals',
    placement: { _tag: 'section', value: 'island:discover' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(DiscoverNoDeps, {})
        panel = panel
          .resolve(DiscoverLoadPlugins, DiscoverMessage.LoadedPlugins({ plugins: [] }))
          .resolve(LoadSteps, DiscoverMessage.LoadedSteps({ steps: [] }))
          .resolve(LoadCatalog, DiscoverMessage.CatalogUnreachable({ hint: 'Serve /catalog.json beside the app.' }))
        choose = () => {
          panel = panel.send(DiscoverMessage.Selected({ id: 'goals' }))
        }
        readUrl = () => {
          panel = panel.send(DiscoverMessage.OpenedByUrl({ id: PageUrl.read().discover }))
        }
        chosen = () => panel.model.selected ?? ''
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Traces: the trace whose waterfall is open. */
const traces = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'Settings › Traces',
    key: 'trace',
    pick: 'tr-1',
    placement: { _tag: 'section', value: 'traces' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(TracesNoDeps, {})
        panel = panel.resolve(LoadTraces, TracesMessage.Loaded({ traces: [] }))
        if (PageUrl.read().trace !== '') panel = panel.resolve(OpenTrace, TracesMessage.ReceivedTrace({ trace }))
        choose = () => {
          panel = panel.send(TracesMessage.Opened({ traceId: 'tr-1' }))
          panel = panel.resolve(OpenTrace, TracesMessage.ReceivedTrace({ trace }))
        }
        readUrl = () => {
          panel = panel.send(TracesMessage.OpenedByUrl({ traceId: PageUrl.read().trace }))
          if (PageUrl.read().trace !== '') panel = panel.resolve(OpenTrace, TracesMessage.ReceivedTrace({ trace }))
        }
        chosen = () => panel.model.selected?.traceId ?? ''
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Team: whose rows it shows. */
const team = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'Settings › Team',
    // The team panel keeps its owner filter in its own parameter (`PluginUrl`, `p.team.owner`), not the page's.
    key: 'p.team.owner',
    pick: 'agent:reviewer',
    placement: { _tag: 'section', value: 'island:team' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(TeamNoDeps, {})
        panel = panel.resolve(LoadTeam, TeamMessage.Loaded({ teams: [], rows: [], problems: [] }))
        choose = () => {
          panel = panel.send(TeamMessage.ClickedFilter({ owner: 'agent:reviewer' }))
        }
        readUrl = () => {
          panel = panel.send(TeamMessage.FilteredByUrl({ owner: parameter('p.team.owner') }))
        }
        chosen = () => panel.model.filter
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Memory: the search over the notes. */
const memory = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'Settings › Memory',
    key: 'memoryQ',
    pick: 'release notes',
    placement: { _tag: 'section', value: 'island:memory' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(MemoryNoDeps, {})
        panel = panel.resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        if (PageUrl.read().memoryQ !== '') panel = panel.resolve(SearchNotes, MemoryMessage.Searched({ query: PageUrl.read().memoryQ.trim(), hits: [] }))
        // Typing is debounced: the address bar takes the search now, and `Search` asks once the person stops.
        choose = () => {
          panel = panel.send(MemoryMessage.TypedQuery({ value: 'release notes' }))
        }
        readUrl = () => {
          panel = panel.send(MemoryMessage.SearchedByUrl({ value: PageUrl.read().memoryQ }))
          if (PageUrl.read().memoryQ !== '') panel = panel.resolve(SearchNotes, MemoryMessage.Searched({ query: PageUrl.read().memoryQ.trim(), hits: [] }))
        }
        chosen = () => panel.model.query
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Skills: the search over the installed and project skills. */
const skills = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  /** One installed skill: the search only narrows the list, so one row is enough to tell the two apart. */
  const row = {
    name: 'alpha-writer',
    description: 'How to write the alpha notes.',
    origin: 'installed' as const,
    path: '/home/me/.maocode/skills/alpha-writer',
    files: ['SKILL.md'],
    pack: null,
  }
  return {
    surface: 'Settings › Skills',
    key: 'skillsQ',
    pick: 'alpha',
    placement: { _tag: 'section', value: 'island:skills' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(SkillsNoDeps, {})
        panel = panel.resolve(LoadSkills, SkillsMessage.Loaded({ skills: [row] }))
        choose = () => {
          panel = panel.send(SkillsMessage.TypedSearch({ value: 'alpha' }))
        }
        readUrl = () => {
          panel = panel.send(SkillsMessage.OpenedByUrl({ query: PageUrl.read().skillsQ, name: PageUrl.read().skill }))
        }
        chosen = () => panel.model.query
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** Settings › Activity: the window its chips name. */
const activity = (): Surface => {
  let choose = () => {}
  let readUrl = () => {}
  let chosen = () => ''
  return {
    surface: 'Settings › Activity',
    key: 'activitySince',
    pick: '2h',
    placement: { _tag: 'section', value: 'island:activity' },
    open: () =>
      Effect.gen(function* () {
        let panel = yield* Story.make(ActivityNoDeps, {})
        panel = panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
        choose = () => {
          panel = panel.send(ActivityMessage.ClickedSince({ since: '2h' }))
          panel = panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
        }
        readUrl = () => {
          panel = panel.send(
            ActivityMessage.FilteredByUrl({
              since: PageUrl.read().activitySince,
              level: PageUrl.read().activityLevel,
              kinds: [...PageUrl.read().activityKinds],
              entry: PageUrl.read().activityEntry,
            }),
          )
          panel = panel.resolve(LoadActivity, ActivityMessage.Loaded({ entries: [], kinds: [] }))
        }
        chosen = () => panel.model.since
      }),
    choose: () => Effect.sync(choose),
    readUrl: () => Effect.sync(readUrl),
    chosen: () => chosen(),
  }
}

/** One case per surface of the web app: its own control, its reload, and Back and Forward over the searches it writes. */
const surfaces: ReadonlyArray<() => Surface> = [threadList, board, usage, settingsSections, config, plugins, discover, traces, team, memory, skills, activity]

/** Whether a link naming this surface lands on it: the shell's boot state, as a reload of that link reads it. */
const lands = (placement: Placement): boolean => {
  const link = placement._tag === 'section' ? `?settings=${encodeURIComponent(placement.value)}` : placement._tag === 'board' ? '?board=1' : ''
  // A reload: the browser is at that URL, and the shell and the child it places read it there.
  goTo(link)
  const booted = bootModel(link.slice(1))
  if (placement._tag === 'section') return booted.settingsTab === placement.value
  if (placement._tag === 'board') return booted.backlog.open
  return booted.settingsTab === 'general'
}

afterEach(() => {
  globalThis.history.replaceState(null, '', '/')
})

describe('a surface keeps its view state in the URL', () => {
  for (const surfaceOf of surfaces) {
    const surface = surfaceOf()
    it.effect(`${surface.surface}: its control writes the URL, a reload draws it, Back drops it and Forward finds it`, () =>
      Effect.gen(function* () {
        assert.isTrue(lands(surface.placement), `a link lands on ${surface.surface}`)

        // The page a person lands on: the surface's default choice, and the address bar says nothing about it.
        goTo('')
        yield* surface.open()
        assert.strictEqual(surface.chosen(), '', `${surface.surface} starts on its default`)

        // Its own control sets the choice, and the address bar carries it.
        yield* surface.choose()
        assert.strictEqual(parameter(surface.key), surface.pick, `${surface.surface} writes \`${surface.key}\``)
        const picked = search()

        // A reload: a fresh instance on that same search draws the same choice, not the default.
        yield* surface.open()
        assert.strictEqual(surface.chosen(), surface.pick, `${surface.surface} boots on the search it wrote`)

        // Back: the address bar names the entry before, and the surface follows it without another click.
        goTo('')
        yield* surface.readUrl()
        assert.strictEqual(surface.chosen(), '', `${surface.surface} follows Back`)

        // Forward: the choice's entry again, and the same view.
        goTo(picked)
        yield* surface.readUrl()
        assert.strictEqual(surface.chosen(), surface.pick, `${surface.surface} follows Forward`)
      }),
    )
  }
})
