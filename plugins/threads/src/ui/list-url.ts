import { PluginUrl } from '@maocode/web-plugin'
import { PluginUrlState } from '@maocode/web-plugin/url-state'
import { Option, Schema } from 'effect'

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

/**
 * The list's own URL parameters (`p.threads.q`, `.sort`, `.filter`, `.group`, `.project`): its search, order, preset,
 * grouping and project, so a link, a reload and Back land on the same list.
 */
export const urlParams = PluginUrl.declare({
  q: Schema.optionalKey(Schema.String),
  sort: Schema.optionalKey(ThreadSort),
  filter: Schema.optionalKey(ThreadFilter),
  group: Schema.optionalKey(ThreadGroup),
  project: Schema.optionalKey(Schema.String),
})

/** The list's URL state with every default filled in. */
export interface ListUrlState {
  readonly q: string
  readonly sort: ThreadSort
  readonly filter: ThreadFilter
  readonly group: ThreadGroup
  /** Its path, or `''` for every project. */
  readonly project: string
}

/** One parameter's change: a value sets it, `null` removes it, an absent name keeps its value. */
type ListUrlPatch = Partial<Readonly<Record<keyof ListUrlState, string | null>>>

/** Decodes one parameter, falling back to its default: a link with a typo opens the list it is on, never an error. */
const decoded = <A>(schema: Schema.Codec<A, string>, value: string | undefined, fallback: A): A =>
  value === undefined || value === '' ? fallback : Option.getOrElse(Schema.decodeUnknownOption(schema)(value), () => fallback)

export class ListUrl {
  static read(): ListUrlState {
    const carried = PluginUrlState.current({ plugin: 'threads', params: urlParams })
    return {
      q: carried['q'] ?? '',
      sort: decoded(ThreadSort, carried['sort'], 'recent'),
      filter: decoded(ThreadFilter, carried['filter'], 'all'),
      group: decoded(ThreadGroup, carried['group'], 'state'),
      project: carried['project'] ?? '',
    }
  }

  /** `push` adds a history entry (a preset, a project), `replace` refines the current one (a keystroke in the search). */
  static write(changes: ListUrlPatch, mode: 'push' | 'replace' = 'replace'): void {
    const values = Object.fromEntries(Object.entries(changes).map(([name, value]) => [name, value ?? '']))
    PluginUrlState.write({ plugin: 'threads', values, mode })
  }

  /** Back and Forward. */
  static readonly changes = PluginUrlState.changes
}
