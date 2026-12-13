import { contribute, Kernel, whenLoaded } from '@notrecode/kernel'
import { threadsFacts } from '@notrecode/threads/facts'
import { Effect } from 'effect'
import { agentChildren } from './contracts.ts'

/** The thread list row's subagent count (`threads.facts`): the children each thread delegated to. */
export const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'delegation-subagents',
    map: output =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const facts = yield* Effect.forEach(
          output.facts,
          facts =>
            kernel.invoke(agentChildren, { threadId: facts.thread }).pipe(
              Effect.map(children => ({ ...facts, subagents: children.length })),
              Effect.orElseSucceed(() => facts),
            ),
          { concurrency: 8 },
        )

        return { facts }
      }),
  }),
)
