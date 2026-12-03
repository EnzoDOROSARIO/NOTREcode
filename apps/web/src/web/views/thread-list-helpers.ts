import type { Thread } from '@maocode/threads/contracts'
import { Option } from 'effect'
import type { ThreadFilter, ThreadSort } from '../url-state.ts'
import { refreshesOn } from './thread-refresh.ts'

/**
 * The unread badge a row shows. A thread open in any panel reads as read: opening a thread marks its inbox rows read,
 * and a thread created from the composer is open by definition, so it never wears a badge the user can see.
 */
const unreadCount = (unread: ReadonlyArray<{ readonly thread: string | null }>, threadId: string, openIds: ReadonlyArray<string>): number =>
  openIds.includes(threadId) ? 0 : unread.filter(row => row.thread === threadId).length

/**
 * Who started a thread, when that is not the person looking at it. The viewer is the participant the page signed in as;
 * without one (the served page before its session loads, the dev transport) only another installation is labelled, so a
 * row never names the person reading it. Chunk F adds the client and host an origin row records.
 */
const creator = (thread: Pick<Thread, 'createdBy'>, viewer: Option.Option<string>): Option.Option<string> =>
  Option.isSome(viewer)
    ? thread.createdBy.id === viewer.value
      ? Option.none()
      : Option.some(thread.createdBy.id)
    : thread.createdBy.installation === null
      ? Option.none()
      : Option.some(thread.createdBy.id)

/** A project group's key: the project path, or `''` for threads that carry none. */
const projectKey = (thread: Pick<Thread, 'project'>): string => thread.project ?? ''

/** The folder name a project group is headed with; the path stays in the button's title. */
const projectLabel = (project: string | null): string => {
  if (project === null) return 'No project'
  return segmentsOf(project).at(-1) ?? project
}

/** A path's segments: what a group can show of it, shortest last. */
const segmentsOf = (project: string): ReadonlyArray<string> => project.split('/').filter(segment => segment !== '')

/** The last `depth` segments of a path, joined: the shortest form that can name one folder among several. */
const suffixOf = (segments: ReadonlyArray<string>, depth: number): string =>
  (depth >= segments.length ? segments : segments.slice(segments.length - depth)).join('/')

/**
 * What each named project group is headed with when they must be told apart (VISION §10.17). A folder name nobody
 * shares stays short (`maocode`); only the groups whose last segment repeats grow a parent, and only as far as the
 * labels stay the same string. The keys are untouched: a collapse still remembers the path, never the label.
 */
const distinguishingLabels = (projects: ReadonlyArray<string>): ReadonlyMap<string, string> => {
  const segments = new Map(projects.map(project => [project, segmentsOf(project)]))
  const depths = new Map(projects.map(project => [project, 1]))
  for (let round = 0; round <= projects.length; round += 1) {
    const labels = new Map(
      projects.map(project => [
        project,
        (segments.get(project) ?? []).length === 0 ? project : suffixOf(segments.get(project) ?? [], depths.get(project) ?? 1),
      ]),
    )
    const byLabel = new Map<string, Array<string>>()
    for (const [project, label] of labels) {
      const sharing = byLabel.get(label)
      if (sharing === undefined) byLabel.set(label, [project])
      else sharing.push(project)
    }
    const colliding = [...byLabel.values()].filter(sharing => sharing.length > 1).flat()
    if (colliding.length === 0) return labels
    // One parent further for every group still sharing a label; a path with nothing left to show keeps what it has.
    for (const project of colliding) depths.set(project, Math.min((depths.get(project) ?? 1) + 1, (segments.get(project) ?? []).length))
  }
  return new Map(projects.map(project => [project, project]))
}

/** One project's threads, newest first: what a collapsible header in the list draws. */
export interface ThreadProjectGroup {
  readonly key: string
  readonly label: string
  readonly threads: ReadonlyArray<Thread>
  readonly collapsed: boolean
}

/** The rows in the order the list's `sort` asks for: newest first, oldest first, or by title. */
const orderThreads = (threads: ReadonlyArray<Thread>, sort: ThreadSort): ReadonlyArray<Thread> =>
  [...threads].sort(
    sort === 'oldest'
      ? (left, right) => left.updatedAt - right.updatedAt
      : sort === 'title'
        ? (left, right) => left.title.localeCompare(right.title)
        : (left, right) => right.updatedAt - left.updatedAt,
  )

/**
 * The threads the list draws for its `filter`: every unarchived one, the ones carrying unread rows, or the archived
 * ones. An archived thread is read-only, so it is never in the others. Working and Done read the rows' facts, so the
 * list narrows those itself; here they are every unarchived thread.
 */
const drawnThreads = (threads: ReadonlyArray<Thread>, filter: ThreadFilter, unread: ReadonlyArray<{ readonly thread: string | null }>): ReadonlyArray<Thread> =>
  filter === 'archived'
    ? threads.filter(thread => thread.archivedAt !== null)
    : filter === 'unread'
      ? threads.filter(thread => thread.archivedAt === null && unread.some(row => row.thread === thread.id))
      : threads.filter(thread => thread.archivedAt === null)

/**
 * Threads by project, named projects in name order and the projectless group last (QA C: web threads carry
 * `project: null`, so one group holds them until the create path records a project). A collapsed key hides only its
 * own rows; rows are drawn in the order `sort` names inside a group. Two folders with the same name are told apart by
 * the shortest parent suffix that does it, and the key stays the path a collapse remembers.
 */
const projectGroups = (threads: ReadonlyArray<Thread>, collapsed: ReadonlyArray<string>, sort: ThreadSort = 'recent'): ReadonlyArray<ThreadProjectGroup> => {
  const byKey = new Map<string, Array<Thread>>()
  for (const thread of threads) {
    const key = projectKey(thread)
    const group = byKey.get(key)
    if (group === undefined) byKey.set(key, [thread])
    else group.push(thread)
  }
  const labels = distinguishingLabels([...byKey.keys()].filter(key => key !== ''))
  return [...byKey.entries()]
    .map(([key, items]) => ({
      key,
      label: key === '' ? projectLabel(null) : (labels.get(key) ?? key),
      threads: orderThreads(items, sort),
      collapsed: collapsed.includes(key),
    }))
    .sort((left, right) => (left.key === '' ? 1 : right.key === '' ? -1 : left.key.localeCompare(right.key)))
}

/** The toast an archive shows: one line, the thread's own title, and Undo is the toast's action. */
const archiveToast = (title: string): string => `Archived “${title}”`

/** What a typed rename sends: the trimmed title, or `null` when the field is blank and the rename cancels. */
const renameTitle = (title: string): string | null => {
  const trimmed = title.trim()
  return trimmed === '' ? null : trimmed.slice(0, 200)
}

/** What a thread row reads from its thread: when the list reloads, how many unread rows it wears, who started it. */
export class ThreadRow {
  static readonly refreshesOn = refreshesOn
  static readonly unreadCount = unreadCount
  static readonly creator = creator
  static readonly orderThreads = orderThreads
  static readonly drawnThreads = drawnThreads
  static readonly projectGroups = projectGroups
  static readonly projectLabel = projectLabel
  static readonly archiveToast = archiveToast
  static readonly renameTitle = renameTitle
}
