import { Clock, Duration, Effect, Semaphore } from 'effect'
import type { Process, ThreadRunning } from './contracts.ts'
import { readAnyway } from './table-mark.ts'

/** The running jobs of each thread: a terminal is a person's shell, not a job. */
export const countRunning = (processes: Iterable<Process>): ReadonlyArray<ThreadRunning> => {
  const running = new Map<string, number>()
  for (const process of processes)
    if (process.status === 'running' && !process.terminal && process.thread !== null) running.set(process.thread, (running.get(process.thread) ?? 0) + 1)

  return Array.from(running, ([thread, count]) => ({ thread, running: count }))
}

/**
 * The counts of the supervisor's table, kept until its mark moves. The supervisor writes the mark before it answers a
 * start or a stop, and the mark is read before the table, so a change is in the next answer. Like `tableReads`, the table
 * is read anyway once the counts are old, and each time while there is no mark. Reads that come together share one.
 */
export const heldCounts = <E, R, R2>(options: {
  readonly mark: Effect.Effect<string | undefined, never, R>
  readonly table: Effect.Effect<ReadonlyArray<Process>, E, R2>
}): Effect.Effect<ReadonlyArray<ThreadRunning>, E, R | R2> => {
  const one = Semaphore.makeUnsafe(1)
  let held: { readonly mark: string; readonly at: number; readonly counts: ReadonlyArray<ThreadRunning> } | undefined

  return one.withPermit(
    Effect.gen(function* () {
      const mark = yield* options.mark
      const at = yield* Clock.currentTimeMillis
      if (held !== undefined && held.mark === mark && at - held.at < Duration.toMillis(readAnyway)) return held.counts
      const counts = countRunning(yield* options.table)
      held = mark === undefined ? undefined : { mark, at, counts }

      return counts
    }),
  )
}
