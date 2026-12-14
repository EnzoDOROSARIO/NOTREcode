import { contribute } from '@notrecode/kernel/contribution'
import { Effect, Stream } from 'effect'
import { agentEvents } from '../contracts.ts'
import type { ContributionDomain } from './sources.ts'

/** `agent.events`: the loop's partial turn updates, filtered to one run or thread, resumable from an offset. */
export const eventsDomain: ContributionDomain = {
  file: 'events.ts',
  order: 18,
  build: sources =>
    Effect.succeed([
      contribute(agentEvents).impl({
        name: 'live',
        run: input =>
          Stream.unwrap(
            Effect.map(sources.subscribeEvents(input.after), deliveries =>
              deliveries.pipe(
                Stream.filter(
                  delivery =>
                    delivery._tag === 'Lagged' ||
                    ((input.runId === undefined || delivery.value.runId === input.runId) &&
                      (input.threadId === undefined || delivery.value.threadId === input.threadId)),
                ),
                Stream.map(delivery => (delivery._tag === 'Lagged' ? delivery : { _tag: 'Delivery' as const, cursor: delivery.offset, event: delivery.value })),
              ),
            ),
          ),
      }),
    ]),
}
