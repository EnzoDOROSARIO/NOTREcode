import type { AgentEvent } from '@maocode/agent-loop/contracts'
import type { Thread } from '@maocode/threads/contracts'
import { Option } from 'effect'

/**
 * Whether an agent event should make the sidebar read its first page again. A thread is created before its run starts,
 * so the first step of a turn lists it while it runs; a finished turn also refreshes the age and order. Other steps
 * change nothing the list shows.
 */
const refreshesOn = (event: AgentEvent): boolean => event._tag === 'TurnFinished' || (event._tag === 'StepStarted' && event.step === 1)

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
  const segments = project.split('/').filter(segment => segment !== '')
  return segments.at(-1) ?? project
}

/** One project's threads, newest first: what a collapsible header in the list draws. */
export interface ThreadProjectGroup {
  readonly key: string
  readonly label: string
  readonly threads: ReadonlyArray<Thread>
  readonly collapsed: boolean
}

/**
 * Threads by project, named projects in name order and the projectless group last (QA C: web threads carry
 * `project: null`, so one group holds them until the create path records a project). A collapsed key hides only its
 * own rows; threads stay newest first inside a group.
 */
const projectGroups = (threads: ReadonlyArray<Thread>, collapsed: ReadonlyArray<string>): ReadonlyArray<ThreadProjectGroup> => {
  const byKey = new Map<string, Array<Thread>>()
  for (const thread of threads) {
    const key = projectKey(thread)
    const group = byKey.get(key)
    if (group === undefined) byKey.set(key, [thread])
    else group.push(thread)
  }
  return [...byKey.entries()]
    .map(([key, items]) => ({
      key,
      label: projectLabel(key === '' ? null : key),
      threads: [...items].sort((left, right) => right.updatedAt - left.updatedAt),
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
  static readonly projectGroups = projectGroups
  static readonly projectLabel = projectLabel
  static readonly archiveToast = archiveToast
  static readonly renameTitle = renameTitle
}
