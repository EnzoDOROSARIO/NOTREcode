import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { threadsFacts } from '@notrecode/threads/facts'
import { Effect } from 'effect'
import { processesRunning } from './contracts.ts'

/** The thread list row's job count (`threads.facts`): the counts alone, never the list of processes. */
export const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'processes-jobs',
    map: output =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const { threads } = yield* kernel.invoke(processesRunning, {})
        const running = new Map(threads.map(each => [each.thread, each.running]))

        return { facts: output.facts.map(facts => ({ ...facts, jobs: running.get(facts.thread) ?? 0 })) }
      }).pipe(Effect.orElseSucceed(() => output)),
  }),
)
