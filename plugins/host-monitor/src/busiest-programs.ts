import type { HostShape } from '@notrecode/host'
import { Clock, Effect } from 'effect'
import type { HostPrograms } from './contracts.ts'

/** One process as the process watch reads it: its program's name and the processor time it used since it started. */
export interface ProgramRow {
  readonly pid: number
  readonly name: string
  readonly cpuTimeMs: number
}

interface Reading {
  readonly at: number
  readonly rows: ReadonlyArray<ProgramRow>
  /** Of all processors together, since the machine started. */
  readonly busyMs: number
  readonly totalMs: number
}

/** Programs named per stretch, largest first. */
const maxPrograms = 5
/** Of the whole machine, in tenths: less than one is not worth a name. */
const percentOf = (part: number, whole: number) => Math.min(100, Math.max(0, Math.round((part / whole) * 1_000) / 10))

/** What each program used between two readings. `null` where the system does not say how much there was to use. */
const between = (before: Reading, after: Reading): HostPrograms | null => {
  const wholeMs = after.totalMs - before.totalMs
  if (wholeMs <= 0) return null
  const earlier = new Map(before.rows.map(row => [row.pid, row]))
  const used = new Map<string, number>()
  for (const row of after.rows) {
    const known = earlier.get(row.pid)
    // A pid given to another process since then: that one is new, and all its time is of this stretch.
    const same = known !== undefined && known.name === row.name && known.cpuTimeMs <= row.cpuTimeMs
    used.set(row.name, (used.get(row.name) ?? 0) + row.cpuTimeMs - (same ? known.cpuTimeMs : 0))
  }
  const programs = [...used]
    .map(([name, ms]) => ({ name, percent: percentOf(ms, wholeMs) }))
    .filter(({ percent }) => percent > 0)
    .toSorted((left, right) => right.percent - left.percent)
    .slice(0, maxPrograms)
  const named = programs.reduce((sum, { percent }) => sum + percent, 0)
  const busy = percentOf(after.busyMs - before.busyMs, wholeMs)

  return { from: before.at, to: after.at, programs, restPercent: Math.max(0, Math.round((busy - named) * 10) / 10) }
}

/** Keeps which programs used the processors between the last two readings of the process watch. It reads no process itself. */
const make = (cpuTimes: HostShape['cpuTimes']) => {
  let last: Reading | undefined
  let latest: HostPrograms | null = null
  const add = Effect.fnUntraced(function* (rows: ReadonlyArray<ProgramRow>) {
    const { busyMs, totalMs } = yield* cpuTimes
    const reading = { at: yield* Clock.currentTimeMillis, rows, busyMs, totalMs }
    latest = last === undefined ? null : between(last, reading)
    last = reading
  })

  return { add, latest: Effect.sync(() => latest) }
}

export const BusiestPrograms = { make }
