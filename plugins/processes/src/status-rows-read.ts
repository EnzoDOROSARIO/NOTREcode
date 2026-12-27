import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { threadsTitles } from '@notrecode/threads/contracts'
import { Array, Effect } from 'effect'
import { processesList, processesStatusRows } from './contracts.ts'
import { ProcessNames } from './names.ts'
import { processRows } from './status-rows.ts'

/** The most threads `threads.titles` answers in one call. */
const pageSize = 100

/** `processes.statusRows`, through the kernel: `processes.list` and the titles of the threads that started them. */
export const processStatusRows = contribute(processesStatusRows).impl({
  name: 'status-rows',
  run: () =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const processes = yield* kernel.invoke(processesList, {})
      const running = processes.filter(process => process.status === 'running')
      const threadIds = [...new Set(running.flatMap(process => ProcessNames.threadOf(process) ?? []))]
      const titles = yield* Effect.forEach(Array.chunksOf(threadIds, pageSize), threads => kernel.invoke(threadsTitles, { threads }), {
        concurrency: 3,
      }).pipe(
        Effect.map(pages => new Map(pages.flatMap(page => page.threads.map(thread => [thread.id, thread.title] as const)))),
        // Without the threads plugin a list without titles is better than no list.
        Effect.orElseSucceed((): ReadonlyMap<string, string> => new Map()),
      )

      return processRows({ processes: running, titles })
    }),
})
