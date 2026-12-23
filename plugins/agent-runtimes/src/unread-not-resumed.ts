import { OperationDenied } from '@notrecode/kernel/errors'
import { drainGateContribution } from '@notrecode/runtime-contracts/serve-restart'
import { ThreadNotFound } from '@notrecode/threads/contracts'
import { Cause, Effect } from 'effect'

/**
 * Why the turn reading a thread's unread input did not start, or null when this server has nothing to try again: the old
 * server handed its port to a successor, which starts that turn itself, or the thread was deleted.
 */
export const unreadRefusal = (cause: Cause.Cause<unknown>): string | null => {
  const error = Cause.squash(cause)
  if (error instanceof ThreadNotFound) return null
  if (!(error instanceof OperationDenied)) return String(error)

  return error.by === drainGateContribution ? null : `${error.by}: ${error.reason}`
}

/** Logs that the turn reading a thread's unread input did not start. */
export const unreadNotResumed = (options: { readonly threadId: string; readonly cause: Cause.Cause<unknown> }) =>
  Effect.suspend(() => {
    if (unreadRefusal(options.cause) === null) return Effect.void
    const error = Cause.squash(options.cause)
    const refusal = error instanceof OperationDenied ? { refusedBy: error.by, reason: error.reason } : {}
    return Effect.logWarning('input a turn never read could not be started; it is tried again until a turn reads it', {
      threadId: options.threadId,
      ...refusal,
      cause: options.cause,
    }).pipe(
      // Both servers write serve.log during a handover, so only the pid tells the draining one from its successor.
      Effect.annotateLogs({ pid: process.pid }),
    )
  })
