import type { Invocation } from '@notrecode/kernel/invocation'
import type { LeftoverOwner } from './contracts.ts'

/**
 * The owner record for something a caller just started, taken from the invocation that asked for it: the thread it
 * serves, the participant that ordered it, whether a test run is the caller, the process's own pid, and when. Every
 * plugin that starts something durable writes this at that moment (the processes supervisor on `processes.start`), so a
 * leftover can later say who its owner was instead of guessing from a name or a path.
 */
export const ownerOf = (options: {
  readonly invocation: Invocation
  readonly test: boolean
  readonly at: number
  /** The starting process's own pid, when the owner has one; null for a thread or a person reached over a transport. */
  readonly pid?: number | null
}): LeftoverOwner => ({
  thread: options.invocation.scope.thread ?? null,
  by: { id: options.invocation.participant.id, kind: options.invocation.participant.kind },
  test: options.test,
  pid: options.pid ?? null,
  since: options.at,
})
