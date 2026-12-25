import { Effect, FileSystem } from 'effect'
import { Host } from './host.ts'

/**
 * Where the OS puts a process among the others. The niceness alone misleads on a Linux that sorts programs by name: the
 * `ananicy` service, for one, moves every `node` into the idle class and sets its niceness itself, whatever shell started
 * it (seen 2026-12-25). There no terminal gives a normal priority back, so a message must not send a person to one.
 */
interface Standing {
  /** 0 is normal, above it lowered; `undefined` when the OS does not say. */
  readonly niceness: number | undefined
  /** Linux's idle class (`SCHED_IDLE`): it runs when nothing else wants the processor. `nice` never sets it, a rule of the machine does. */
  readonly idleClass: boolean
}

const schedIdle = 5

/** The `policy` field (41) of a `/proc/<pid>/stat` line. The program's name is in brackets and may hold spaces, so fields count from the last one. */
const isIdleStat = (stat: string): boolean => {
  const fromState = stat.slice(stat.lastIndexOf(')') + 2).split(' ')

  return Number(fromState[41 - 3]) === schedIdle
}

const of = Effect.fn('process standing')(function* (pid: number) {
  const host = yield* Host
  const fs = yield* FileSystem.FileSystem
  const idleClass =
    host.platform === 'linux' &&
    (yield* fs.readFileString(`/proc/${String(pid)}/stat`).pipe(
      Effect.map(isIdleStat),
      Effect.orElseSucceed(() => false),
    ))
  const standing: Standing = { niceness: yield* host.niceness(pid), idleClass }

  return standing
})

export const ProcessStanding = { of, isIdleStat } as const
