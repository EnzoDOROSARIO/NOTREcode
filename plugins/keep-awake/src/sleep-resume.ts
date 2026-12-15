/**
 * The host slept: wall time moved ahead of monotonic time by more than the threshold. The OS suspends both timers and
 * leases that assume uninterrupted time (`setTimeout`, leases, the keep-awake assertion), so a running thread's next
 * step reads one bounded reminder that the host resumed, and nothing in the cached prefix moves.
 */
import { Clock, Duration, Effect } from 'effect'

export interface SleepSample {
  /** Unix milliseconds: it jumps over the sleep. */
  readonly wallMs: number
  /** Monotonic milliseconds: it stops while the host sleeps. */
  readonly monotonicMs: number
}

/** When the host slept and came back. */
export interface HostResumption {
  /** When the host resumed: the wall time of the sample that saw the gap. */
  readonly resumedAt: number
  /** How long the host slept, in milliseconds. */
  readonly sleptMs: number
}

/** One runtime context entry, the shape `agent.context.inject` collects: this module appends `host-resumed` entries. */
export interface InjectedEntry {
  readonly kind: string
  readonly key: string
  readonly text: string
  readonly source: string
}

/** How the sleep watch samples, bounds and reports: the defaults suit a laptop and a server alike. */
interface SleepWatchOptions {
  /** False never samples. Default true. */
  readonly enabled?: boolean | undefined
  /** How often both clocks are sampled. Default 30 s. */
  readonly intervalMs?: number | undefined
  /** A wall-minus-monotonic gap at or above this is a sleep. Default 60 s. */
  readonly thresholdMs?: number | undefined
  /** How long a resumption reaches the next step of running threads. Default 10 minutes. */
  readonly noticeMs?: number | undefined
  /** Where the sample comes from: a test hands in its own reading, so a gap is decided, never waited for. */
  readonly sample?: Effect.Effect<SleepSample> | undefined
}

const sleepWatchDefaults = { intervalMs: 30_000, thresholdMs: 60_000, noticeMs: 10 * 60_000 } as const

/** The active clock, as both readings the gap needs. */
const liveSample: Effect.Effect<SleepSample> = Effect.gen(function* () {
  const wallMs = yield* Clock.currentTimeMillis
  const monotonicMs = Number((yield* Clock.monotonicTimeNanos) / 1_000_000n)

  return { wallMs, monotonicMs }
})

/**
 * Milliseconds the host slept between two samples: wall time minus monotonic time moved further than the threshold, or
 * `undefined` for an ordinary interval (or a wall clock corrected backwards, which is not a sleep).
 */
const sleepGapMs = (input: { readonly previous: SleepSample; readonly current: SleepSample; readonly thresholdMs: number }): number | undefined => {
  const gap = input.current.wallMs - input.previous.wallMs - (input.current.monotonicMs - input.previous.monotonicMs)
  return gap >= input.thresholdMs ? Math.round(gap) : undefined
}

/** The words a running agent thread reads in its next step. */
const hostResumedText = (input: { readonly sleptMs: number }): string => {
  const minutes = Math.max(1, Math.round(input.sleptMs / 60_000))
  return `The host resumed after sleeping ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}: work that was in flight may have missed timers or leases while it slept.`
}

/** The newest resumption inside its notice window, as one `host-resumed` entry; empty when nothing is pending. */
const hostResumedEntries = (input: {
  readonly resumptions: ReadonlyArray<HostResumption>
  readonly now: number
  readonly noticeMs: number
}): ReadonlyArray<InjectedEntry> => {
  const latest = [...input.resumptions].reverse().find(resumption => input.now >= resumption.resumedAt && input.now - resumption.resumedAt <= input.noticeMs)
  if (latest === undefined) return []
  return [
    {
      kind: 'host-resumed',
      key: `sleep-${latest.resumedAt}`,
      text: hostResumedText({ sleptMs: latest.sleptMs }),
      source: 'keep-awake/sleep',
    },
  ]
}

/** Samples both clocks on an interval and reports each gap a sleep explains; runs until its scope closes. */
const watchSleep = Effect.fn('sleep watch')(function* (input: {
  readonly options: SleepWatchOptions
  readonly onResume: (resumption: HostResumption) => Effect.Effect<void>
}) {
  const sample = input.options.sample ?? liveSample
  const thresholdMs = input.options.thresholdMs ?? sleepWatchDefaults.thresholdMs
  const intervalMs = input.options.intervalMs ?? sleepWatchDefaults.intervalMs
  let previous = yield* sample
  yield* Effect.forever(
    Effect.gen(function* () {
      yield* Effect.sleep(Duration.millis(intervalMs))
      const current = yield* sample
      const sleptMs = sleepGapMs({ previous, current, thresholdMs })
      previous = current
      if (sleptMs !== undefined) yield* input.onResume({ resumedAt: current.wallMs, sleptMs })
    }),
  )
})

/** Host sleep detection: the clock gap a sleep explains and the reminder a running thread reads after it. */
export class SleepResume {
  static readonly defaults = sleepWatchDefaults
  static readonly gapMs = sleepGapMs
  static readonly text = hostResumedText
  static readonly entries = hostResumedEntries
  static readonly watch = watchSleep
}
