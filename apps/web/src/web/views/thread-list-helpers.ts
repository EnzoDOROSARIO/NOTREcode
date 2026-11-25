import type { AgentEvent } from '@maocode/agent-loop/contracts'

/**
 * Whether an agent event should make the sidebar read its first page again. A thread is created before its run starts,
 * so the first step of a turn lists it while it runs; a finished turn also refreshes the age and order. Other steps
 * change nothing the list shows.
 */
export const listRefreshesOn = (event: AgentEvent): boolean => event._tag === 'TurnFinished' || (event._tag === 'StepStarted' && event.step === 1)

/**
 * The unread badge a row shows. A thread open in any panel reads as read: opening a thread marks its inbox rows read,
 * and a thread created from the composer is open by definition, so it never wears a badge the user can see.
 */
export const unreadCountFor = (unread: ReadonlyArray<{ readonly thread: string | null }>, threadId: string, openIds: ReadonlyArray<string>): number =>
  openIds.includes(threadId) ? 0 : unread.filter(row => row.thread === threadId).length
