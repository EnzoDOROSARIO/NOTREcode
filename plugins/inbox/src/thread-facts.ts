import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { threadsFacts } from '@notrecode/threads/facts'
import { Effect } from 'effect'
import { inboxThreadCounts } from './contracts.ts'

/**
 * The thread list row's "N notified" (`threads.facts`): the caller's unread notices about each thread, counted for the
 * whole page in one grouped read. `inbox.list` per row also ran its per-thread access read for every row.
 */
export const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'inbox-notified',
    map: output =>
      output.facts.length === 0
        ? Effect.succeed(output)
        : Effect.gen(function* () {
            const kernel = yield* Kernel
            const counts = yield* kernel.invoke(inboxThreadCounts, { threads: output.facts.map(facts => facts.thread) }).pipe(
              Effect.map(found => new Map(found.counts.map(entry => [entry.thread, entry.count] as const))),
              Effect.orElseSucceed(() => new Map<string, number>()),
            )

            return { facts: output.facts.map(facts => ({ ...facts, notified: counts.get(facts.thread) ?? 0 })) }
          }),
  }),
)
