import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { threadsFacts } from '@notrecode/threads/facts'
import { Effect } from 'effect'
import { processesList } from './contracts.ts'

/** The thread list row's job count (`threads.facts`): one read of the table for the whole page, counted per thread. */
export const threadFactsContribution = whenLoaded(
  contribute(threadsFacts).finalize({
    name: 'processes-jobs',
    map: output =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const processes = yield* kernel.invoke(processesList, {})

        const running = new Map<string, number>()
        for (const process of processes)
          if (process.status === 'running' && !process.terminal && process.thread !== null) running.set(process.thread, (running.get(process.thread) ?? 0) + 1)
        return { facts: output.facts.map(facts => ({ ...facts, jobs: running.get(facts.thread) ?? 0 })) }
      }).pipe(Effect.orElseSucceed(() => output)),
  }),
)
