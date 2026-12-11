import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Schema } from 'effect'

/** The thread list's order: newest first (the default), oldest first, or by title. */
export const ThreadSort = Schema.Literals(['recent', 'oldest', 'title'])
export type ThreadSort = typeof ThreadSort.Type

/**
 * Which threads the list draws (DSH's presets): every unarchived one (the default), the ones a turn works on, the
 * unread ones, the done ones, or the archived ones.
 */
export const ThreadFilter = Schema.Literals(['all', 'working', 'unread', 'done', 'archived'])
export type ThreadFilter = typeof ThreadFilter.Type

/** How the list groups its rows: DSH's state sections (the default), one group per project, or one per machine. */
export const ThreadGroup = Schema.Literals(['state', 'project', 'host'])
export type ThreadGroup = typeof ThreadGroup.Type

/**
 * The list's own URL state (`p.threads.q`, `.sort`, `.filter`, `.group`, `.project`): its search, order, preset,
 * grouping and project (`''` for every project), so a link, a reload and Back land on the same list.
 */
export const listUrl = PanelUrl.make({
  plugin: 'threads',
  fields: { q: Schema.String, sort: ThreadSort, filter: ThreadFilter, group: ThreadGroup, project: Schema.String },
  defaults: { q: '', sort: 'recent', filter: 'all', group: 'state', project: '' },
})

/** The list's URL state with every default filled in. */
export type ListUrlState = typeof listUrl.defaults

/**
 * The list is one per page (`multiple: false`) and draws its rows from its first `init`, before any Command could run,
 * so it reads and writes its panel-less names synchronously (`readShared`), through the same `PanelUrl` every plugin view declares.
 */
export class ListUrl {
  static read(): ListUrlState {
    return listUrl.readShared()
  }

  /**
   * `push` adds a history entry (a preset, a project), `replace` refines the current one (a keystroke in the search); a
   * default leaves the address bar.
   */
  static write(changes: Partial<ListUrlState>, mode: 'push' | 'replace' = 'replace'): void {
    listUrl.writeShared(changes, mode)
  }

  /** Back and Forward. */
  static readonly changes = listUrl.changes
}
