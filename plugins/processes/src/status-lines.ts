import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Clock, Effect } from 'effect'
import { type Process, processesList, processesStatusLines } from './contracts.ts'

/** One row per running process, with its age and `notre ps`: the supervisor's own table, never the OS one. */
export const processLines = (processes: ReadonlyArray<Pick<Process, 'name' | 'status' | 'startedAt'>>, now: number): ReadonlyArray<string> =>
  processes
    .filter(process => process.status === 'running')
    .map(process => `process ${process.name} ${process.status} · ${TextKit.age({ now, at: process.startedAt, style: 'detail' })} · notre ps`)

/** The `processes.statusLines` answer: its lines, and how many it lists in words. */
export const processLinesAnswer = (processes: ReadonlyArray<Pick<Process, 'name' | 'status' | 'startedAt'>>, now: number) => {
  const lines = processLines(processes, now)
  return { lines, words: lines.length === 1 ? '1 process' : `${String(lines.length)} processes` }
}

/** `processes.statusLines`: `processes.list`, through the kernel, as the rows `notre status` prints under Activity. */
export const processStatusLines = contribute(processesStatusLines).impl({
  name: 'status-lines',
  run: () =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const processes = yield* kernel.invoke(processesList, {})
      const now = yield* Clock.currentTimeMillis

      return processLinesAnswer(processes, now)
    }),
})
