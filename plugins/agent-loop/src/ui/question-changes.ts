import { Connection, KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schedule, Stream } from 'effect'
import { questionsWatch } from '../question-contracts.ts'

/** A watch that failed (the server refused it or did not answer) is followed again after this wait. */
const retryAfter = Schedule.spaced('30 seconds')

/**
 * Every write to a question, unsettled, for a view's live read (`LiveRead` paces it): those of `thread` (asked, answered,
 * passed up), or every one that waits on the person where it is `''`; and the connection is back after a drop.
 */
export const questionChanges = (thread: string) =>
  Stream.unwrap(
    KernelClient.use(client =>
      Effect.succeed(
        Stream.merge(client.stream(questionsWatch, thread === '' ? {} : { threadId: thread }).pipe(Stream.retry(retryAfter)), Connection.returns(client)),
      ),
    ),
  ).pipe(Stream.catchCause(() => Stream.empty))
