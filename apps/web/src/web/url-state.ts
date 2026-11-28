import { PluginUrl } from '@maocode/web-plugin'
import { Option, Schema } from 'effect'
import type { Url } from 'foldkit/url'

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

/** Which threads the list draws: every unarchived one (the default), the unread ones, or the archived ones. */
export const ThreadFilter = Schema.Literals(['all', 'unread', 'archived'])
export type ThreadFilter = typeof ThreadFilter.Type

/** The board's filter: every card (the default), or only the ones a person has to answer. */
export const BoardFilter = Schema.Literals(['all', 'attention'])
export type BoardFilter = typeof BoardFilter.Type

/** A Settings section: a registry tab (`general`, `usage`, …) or an island's own tab (`island:health`). */
export const SettingsSection = Schema.String.check(
  Schema.isPattern(/^(?:[a-z][a-z0-9-]{0,31}|island:[a-z0-9-]{1,32})$/u, {
    message: 'a Settings section is a tab name such as `general` or `island:health`',
  }),
)
export type SettingsSection = typeof SettingsSection.Type

/** A flag parameter: `1` means on, and an absent parameter (or any other value) means off. */
const Flag = Schema.Literals(['1'])

/** The page's URL state with every default filled in: what a view reads, and what a link is written from. */
export const State = Schema.Struct({
  thread: Schema.String,
  panel: Schema.String,
  settings: Schema.String,
  q: Schema.String,
  sort: ThreadSort,
  filter: ThreadFilter,
  board: Schema.Boolean,
  boardFilter: BoardFilter,
})
export type PageUrlState = typeof State.Type

/** The state of a page whose URL names nothing: the new-thread page with the default list and a closed board. */
const initial: PageUrlState = { thread: '', panel: '', settings: '', q: '', sort: 'recent', filter: 'all', board: false, boardFilter: 'all' }

/** A parameter's raw value, `''` when the URL does not carry it. */
const raw = (search: URLSearchParams, name: string): string => search.get(name) ?? ''

/** Decodes one parameter, falling back to its default: a link with a typo opens the view it is on, never an error. */
const decoded = <A>(schema: Schema.Codec<A, string>, value: string, fallback: A): A =>
  value === '' ? fallback : Option.getOrElse(Schema.decodeUnknownOption(schema)(value), () => fallback)

/** The browser's timer functions, as the list search debounce takes them (a test replaces them with a fake clock). */
export interface Timers {
  readonly set: (millis: number, run: () => void) => unknown
  readonly clear: (handle: unknown) => void
}

const browserTimers: Timers = {
  set: (millis, run) => globalThis.setTimeout(run, millis),
  clear: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
}

/** A run deferred to the end of a quiet period: the next `schedule` replaces the pending one. */
export interface Debounced<A> {
  readonly schedule: (value: A) => void
  readonly cancel: () => void
}

const where = (): Location | undefined => (typeof globalThis.location === 'undefined' ? undefined : globalThis.location)

/** The page's address bar and its history, as the one vocabulary every view reads and writes the URL through. */
export class PageUrl {
  /** The state of a page whose URL names nothing. */
  static readonly initial: PageUrlState = initial

  /** How long a query waits for the typing to stop before the URL carries it. */
  static readonly searchDelayMillis = 300

  /**
   * The state a search string names. Tolerant on purpose: a parameter this build does not know, or a value it cannot
   * decode, is ignored rather than refused, so a link written by another version still opens the page.
   */
  static decode(search: string): PageUrlState {
    const params = new URLSearchParams(search)
    return {
      thread: raw(params, 'thread'),
      panel: raw(params, 'panel'),
      settings: decoded(SettingsSection, raw(params, 'settings'), ''),
      q: raw(params, 'q'),
      sort: decoded(ThreadSort, raw(params, 'sort'), initial.sort),
      filter: decoded(ThreadFilter, raw(params, 'filter'), initial.filter),
      board: decoded(Flag, raw(params, 'board'), '') === '1',
      boardFilter: decoded(BoardFilter, raw(params, 'boardFilter'), initial.boardFilter),
    }
  }

  /** Every parameter this state owns, with its default spelled as `null` (removed) so an encode never writes a no-op. */
  static patchOf(state: PageUrlState): UrlPatch {
    return {
      thread: state.thread === '' ? null : state.thread,
      panel: state.panel === '' ? null : state.panel,
      settings: state.settings === '' ? null : state.settings,
      q: state.q === '' ? null : state.q,
      sort: state.sort === initial.sort ? null : state.sort,
      filter: state.filter === initial.filter ? null : state.filter,
      board: state.board ? '1' : null,
      boardFilter: state.boardFilter === initial.boardFilter ? null : state.boardFilter,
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

  /** The search string a state encodes to, written over `search` so parameters this state does not own survive. */
  static encode(state: PageUrlState, search = ''): string {
    return PageUrl.patch(search, PageUrl.patchOf(state))
  }

  /** The URL state of the page as it stands; the defaults when there is no address bar. */
  static read(): PageUrlState {
    const location = where()
    return location === undefined ? initial : PageUrl.decode(location.search)
  }

  /** What a Foldkit routing Message carries: `url.search` is the whole state of the page it landed on. */
  static decodeUrl(url: Url): PageUrlState {
    return PageUrl.decode(Option.getOrElse(url.search, () => ''))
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

  /** Writes the whole state: the fields this state does not change keep the URL's own value. */
  static save(state: PageUrlState, mode: 'push' | 'replace' = 'replace'): void {
    PageUrl.write(PageUrl.patchOf(state), mode)
  }

  /**
   * One plugin's own parameters (`IslandModule.urlParams`), decoded from this page's address bar: the host hands the
   * values to the island through `IslandParams`, and `None` means the search cannot satisfy the declaration, so the
   * plugin opens with its declared defaults.
   */
  static pluginValues(options: {
    readonly plugin: string
    readonly params: Schema.Struct<Schema.Struct.Fields>
  }): Option.Option<Readonly<Record<string, unknown>>> {
    return PluginUrl.read({ plugin: options.plugin, params: options.params, search: where()?.search ?? '' })
  }

  /** Writes a plugin's parameters, under its namespace, through the same patch as the page's own. */
  static pluginWrite(options: { readonly plugin: string; readonly values: Readonly<Record<string, unknown>> }, mode: 'push' | 'replace' = 'replace'): void {
    PageUrl.write(PluginUrl.patch(options), mode)
  }

  /**
   * Runs `run` with the last value scheduled, once `millis` pass without another schedule. A search box writes its
   * parameter this way, so a typed query lands in the URL once, not once per keystroke.
   */
  static debounced = <A>(millis: number, run: (value: A) => void, timers: Timers = browserTimers): Debounced<A> => {
    let pending: { readonly handle: unknown } | null = null
    const cancel = () => {
      if (pending === null) return
      timers.clear(pending.handle)
      pending = null
    }
    return {
      cancel,
      schedule: value => {
        cancel()
        const slot: { handle: unknown } = {
          handle: timers.set(millis, () => {
            pending = null
            run(value)
          }),
        }
        pending = slot
      },
    }
  }

  /** The thread list's search writer: one debounced `q`, replaced in the current history entry. */
  static debouncedSearch = (timers: Timers = browserTimers): Debounced<string> =>
    PageUrl.debounced(PageUrl.searchDelayMillis, value => PageUrl.write({ q: value.trim() === '' ? null : value }, 'replace'), timers)
}
