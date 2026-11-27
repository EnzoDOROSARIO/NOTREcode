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
  static readonly archiveToast = archiveToast
  static readonly renameTitle = renameTitle
}
