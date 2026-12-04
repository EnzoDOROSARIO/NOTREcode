import { Option, Schema, Stream } from 'effect'

/**
 * The page URL is the state a link carries: which thread and panel are open, which Settings section, the thread
 * list's search, sort and filter, and the board's filter. Everything here is one typed vocabulary for that state —
 * the Effect Schemas below are the only place a parameter's name, its accepted values and its default are written
 * down — and a view reads and writes it through `PageUrl`, never through `location` or `history` itself. Drafts,
 * secrets and transient state (an open menu, a hover, a running mutation) stay out of the URL.
 *
 * Unknown parameters are preserved: `?as=` picks a participant, `?relay=1` and `?gallery` pick a boot path, and a
 * plugin's own parameters (`@maocode/web-plugin`'s `urlParams`, namespaced `p.<plugin>.<name>`) ride along untouched.
 */

/** One parameter's change: a value sets it, `null` removes it, an absent name keeps its place and its value. */
export type UrlPatch = Readonly<Record<string, string | null>>

/** The thread list's order: newest first (the default), oldest first, or by title. */
export const ThreadSort = Schema.Literals(['recent', 'oldest', 'title'])
export type ThreadSort = typeof ThreadSort.Type

/**
 * Which threads the list draws (DSH's presets): every unarchived one (the default), the ones a turn works on, the
 * unread ones, the done ones, or the archived ones.
 */
export const ThreadFilter = Schema.Literals(['all', 'working', 'unread', 'done', 'archived'])
export type ThreadFilter = typeof ThreadFilter.Type

/** How the list groups its rows: DSH's state sections (the default), or one group per project. */
export const ThreadGroup = Schema.Literals(['state', 'project'])
export type ThreadGroup = typeof ThreadGroup.Type

/** The board's filter: every card (the default), or only the ones a person has to answer. */
export const BoardFilter = Schema.Literals(['all', 'attention'])
export type BoardFilter = typeof BoardFilter.Type

/** Settings › Traces' status filter: every stored trace (the default), or only the ones a span failed in. */
export const TraceStatus = Schema.Literals(['all', 'error'])
export type TraceStatus = typeof TraceStatus.Type

/** What Settings › Usage breaks its chart down by: the four the owner asked for, then the two that already existed. */
export const UsageChartBy = Schema.Literals(['provider', 'account', 'model', 'project', 'thread', 'participant'])
export type UsageChartBy = typeof UsageChartBy.Type

/** The window a usage chart covers: today, the last 7 days (the default), the last 30, or everything recorded. */
export const UsageRange = Schema.Literals(['24h', '7d', '30d', 'all'])
export type UsageRange = typeof UsageRange.Type

/**
 * A Settings section: a shell tab (`general`, `usage`, …), an island's own tab (`island:health`), a plugin's page
 * (`plugin:webmcp.settings`) or a plugin's settings form (`config:budgets`).
 */
const SettingsSection = Schema.String.check(
  Schema.isPattern(/^(?:[a-z][a-z0-9-]{0,31}|island:[a-z0-9-]{1,32}|(?:plugin|config):[a-z0-9][a-z0-9.-]{0,63})$/u, {
    message: 'a Settings section is a tab name such as `general`, `island:health` or `plugin:webmcp.settings`',
  }),
)

/** Which sections Settings lists (DSH's All / DSH / Plugins): every one, maocode's own, or the plugins'. */
export const SettingsOrigin = Schema.Literals(['all', 'harness', 'plugins'])
export type SettingsOrigin = typeof SettingsOrigin.Type

/** The page's URL state with every default filled in: what a view reads, and what a link is written from. */
export interface PageUrlState {
  readonly thread: string
  readonly panel: string
  /** The panel's kind: a panel id is minted per device, so a link from another device carries the kind it lands on. */
  readonly view: string
  readonly settings: string
  /** Settings' origin filter: All, maocode or Plugins. */
  readonly settingsIn: SettingsOrigin
  readonly discover: string
  readonly pluginsQ: string
  readonly plugin: string
  /** Settings › Skills: the search over the list; the skill whose instructions are open is `skill`. */
  readonly skillsQ: string
  /** Settings' search, over section titles and every setting's key and description. */
  readonly configQ: string
  /** Settings' Modified filter: only what differs from the defaults. */
  readonly configOnly: boolean
  readonly trace: string
  /** Settings › Traces' list, narrowed to what a person picked: a status, and the operation a trace started from. */
  readonly traceStatus: TraceStatus
  readonly traceOp: string
  readonly memoryQ: string
  /** Settings › Activity: the window its chips name, the level, the kinds it asks for, and the entry it has open. */
  readonly activitySince: string
  readonly activityLevel: string
  readonly activityKinds: ReadonlyArray<string>
  readonly activityEntry: string
  /** Settings › Triggers: the trigger whose history is open. */
  readonly trigger: string
  /** Settings › Past sessions: the search over the archive, and the session it opened. */
  readonly sessionQ: string
  readonly session: string
  /** Settings › Skills: the skill whose instructions the panel shows, by name (`skills.get`). */
  readonly skill: string
  readonly q: string
  readonly sort: ThreadSort
  readonly filter: ThreadFilter
  readonly group: ThreadGroup
  /** The thread list's project: its path, or `''` for every project. */
  readonly project: string
  readonly board: boolean
  readonly boardFilter: BoardFilter
  readonly usageBy: UsageChartBy
  readonly usageRange: UsageRange
}

/** The state of a page whose URL names nothing: the new-thread page with the default list and a closed board. */
const initial: PageUrlState = {
  thread: '',
  panel: '',
  view: '',
  settings: '',
  settingsIn: 'all',
  discover: '',
  pluginsQ: '',
  plugin: '',
  skillsQ: '',
  configQ: '',
  configOnly: false,
  trace: '',
  traceStatus: 'all',
  traceOp: '',
  memoryQ: '',
  activitySince: '',
  activityLevel: '',
  activityKinds: [],
  activityEntry: '',
  trigger: '',
  sessionQ: '',
  session: '',
  skill: '',
  q: '',
  sort: 'recent',
  filter: 'all',
  group: 'state',
  project: '',
  board: false,
  boardFilter: 'all',
  usageBy: 'provider',
  usageRange: '7d',
}

/** A parameter's raw value, `''` when the URL does not carry it. */
const raw = (search: URLSearchParams, name: string): string => search.get(name) ?? ''

/** Decodes one parameter, falling back to its default: a link with a typo opens the view it is on, never an error. */
const decoded = <A>(schema: Schema.Codec<A, string>, value: string, fallback: A): A =>
  value === '' ? fallback : Option.getOrElse(Schema.decodeUnknownOption(schema)(value), () => fallback)

const where = (): Location | undefined => (typeof globalThis.location === 'undefined' ? undefined : globalThis.location)

/** The page's address bar and its history, as the one vocabulary every view reads and writes the URL through. */
export class PageUrl {
  /** The state of a page whose URL names nothing. */
  static readonly initial: PageUrlState = initial

  /**
   * The state a search string names. Tolerant on purpose: a parameter this build does not know, or a value it cannot
   * decode, is ignored rather than refused, so a link written by another version still opens the page.
   */
  static decode(search: string): PageUrlState {
    const params = new URLSearchParams(search)
    return {
      thread: raw(params, 'thread'),
      panel: raw(params, 'panel'),
      view: raw(params, 'view'),
      settings: decoded(SettingsSection, raw(params, 'settings'), ''),
      settingsIn: decoded(SettingsOrigin, raw(params, 'settingsIn'), initial.settingsIn),
      discover: raw(params, 'discover'),
      pluginsQ: raw(params, 'pluginsQ'),
      plugin: raw(params, 'plugin'),
      skillsQ: raw(params, 'skillsQ'),
      configQ: raw(params, 'configQ'),
      configOnly: params.get('configOnly') === '1',
      trace: raw(params, 'trace'),
      traceStatus: decoded(TraceStatus, raw(params, 'traceStatus'), initial.traceStatus),
      traceOp: raw(params, 'traceOp'),
      memoryQ: raw(params, 'memoryQ'),
      activitySince: raw(params, 'activitySince'),
      activityLevel: raw(params, 'activityLevel'),
      activityKinds: raw(params, 'activityKinds') === '' ? [] : raw(params, 'activityKinds').split(','),
      activityEntry: raw(params, 'activityEntry'),
      trigger: raw(params, 'trigger'),
      sessionQ: raw(params, 'sessionQ'),
      session: raw(params, 'session'),
      skill: raw(params, 'skill'),
      q: raw(params, 'q'),
      sort: decoded(ThreadSort, raw(params, 'sort'), initial.sort),
      filter: decoded(ThreadFilter, raw(params, 'filter'), initial.filter),
      group: decoded(ThreadGroup, raw(params, 'group'), initial.group),
      project: raw(params, 'project'),
      board: params.get('board') === '1',
      boardFilter: decoded(BoardFilter, raw(params, 'boardFilter'), initial.boardFilter),
      usageBy: decoded(UsageChartBy, raw(params, 'usageBy'), initial.usageBy),
      usageRange: decoded(UsageRange, raw(params, 'usageRange'), initial.usageRange),
    }
  }

  /** `search` with the patch applied: `null` removes a parameter, a value sets it, the others keep their order. */
  static patch(search: string, changes: UrlPatch): string {
    const params = new URLSearchParams(search)
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) params.delete(name)
      else params.set(name, value)
    }
    const query = params.toString()
    return query === '' ? '' : `?${query}`
  }

  /** The URL state of the page as it stands; the defaults when there is no address bar. */
  static read(): PageUrlState {
    const location = where()
    return location === undefined ? initial : PageUrl.decode(location.search)
  }

  /**
   * Writes one parameter change to the address bar. `push` adds a history entry (opening a thread or a Settings
   * section from elsewhere: Back returns to where the user was), `replace` refines the current one (a keystroke in the
   * list search, a sort toggle) so a long search does not fill the history with its own letters. An unchanged patch
   * touches nothing, so two views patching different parameters never fight: each keeps the other's. Nothing happens
   * outside a browser (a test, a replay page, a worker), where the module stays usable.
   */
  static write(changes: UrlPatch, mode: 'push' | 'replace' = 'replace'): void {
    const location = where()
    if (location === undefined || typeof globalThis.history === 'undefined') return
    const search = PageUrl.patch(location.search, changes)
    if (search === location.search) return
    const url = `${location.pathname}${search}${location.hash}`
    if (mode === 'push') globalThis.history.pushState(null, '', url)
    else globalThis.history.replaceState(null, '', url)
  }

  /**
   * Back and Forward: the browser's own signal that the address bar changed under the page, which a view maps to the
   * message that reads the URL into its model. Empty where there is no history to walk (a test, a replay page, a
   * worker), so the subscription a view always makes costs nothing there.
   */
  static readonly changes: Stream.Stream<void> = Stream.suspend(() =>
    typeof globalThis.window === 'undefined'
      ? Stream.empty
      : Stream.fromEventListener<PopStateEvent>(globalThis.window, 'popstate').pipe(Stream.map(() => undefined)),
  )

  /** The address bar's search as it stands, for the plugin parameters this module does not decode itself. */
  static search(): string {
    return where()?.search ?? ''
  }

  /**
   * The address this page is served from (`https://host:7340`), without a path: what a teammate calls this installation
   * at, so an invite link can name it. `''` outside a browser, where there is no page to reach.
   */
  static served(): string {
    return where()?.origin ?? ''
  }
}
