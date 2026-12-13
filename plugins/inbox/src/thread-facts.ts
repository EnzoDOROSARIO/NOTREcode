import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { threadsFacts } from '@notrecode/threads/facts'
import { Effect } from 'effect'
import { inboxList } from './contracts.ts'

/** The thread list row's "N notified" (`threads.facts`): the caller's unread notices about each thread. */
export const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'inbox-notified',
    map: output =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const facts = yield* Effect.forEach(
          output.facts,
          facts =>
            kernel.invoke(inboxList, { thread: facts.thread, limit: 50 }).pipe(
              Effect.map(page => ({ ...facts, notified: page.items.length })),
              Effect.orElseSucceed(() => facts),
            ),
          { concurrency: 8 },
        )

        return { facts }
      }),
  }),
)
