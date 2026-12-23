import { Cause, Effect } from 'effect'
import { queueContributions } from '../queue.ts'
import type { ContributionDomain } from './sources.ts'

/**
 * The thread message queue: messages sent one per turn after the running one completes. Its follower sends a thread's
 * next queued message when its turn completes, and lives as long as the plugin.
 */
export const queueDomain: ContributionDomain = {
  file: 'queue.ts',
  order: 4,
  build: sources =>
    sources.queue.enabled
      ? Effect.gen(function* () {
          const queue = yield* queueContributions(sources.queue)
          yield* Effect.forkScoped(queue.follow.pipe(Effect.catchCause(cause => Effect.logWarning(`the message queue stopped: ${Cause.pretty(cause)}`))))

          return [...queue.contributions]
        })
      : Effect.succeed([]),
}
