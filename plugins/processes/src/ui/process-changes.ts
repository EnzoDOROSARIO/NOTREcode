import { Connection, KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schedule, Stream } from 'effect'
import { processesWatch } from '../contracts.ts'

/** Changes this close together (a restart: a stop, then a start) are one read. */
const settle = '150 millis'
/** A watch that failed (the supervisor did not answer) is followed again after this wait. */
const retryAfter = Schedule.spaced('30 seconds')

/**
 * When a view reads its processes again: one started, stopped, exited or was heard of from another machine
 * (`processes.watch`, one stream however many views of the page follow it), or the connection is back after a drop.
 */
export const processChanges = Stream.unwrap(
  KernelClient.use(client => Effect.succeed(Stream.merge(client.stream(processesWatch, {}).pipe(Stream.retry(retryAfter)), Connection.returns(client)))),
).pipe(
  Stream.debounce(settle),
  Stream.catchCause(() => Stream.empty),
)
