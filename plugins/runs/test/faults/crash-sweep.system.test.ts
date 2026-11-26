/**
 * A crash before every single journal write of four run scenarios, then recovery: the end must equal the crash-free run
 * (I1–I6, see `harness.ts`). One sweep per scenario, ~30 schedules each on a scratch database.
 *
 * `KNOWN` lists the crash windows that still break an invariant today, one entry per offending write, pasted from the
 * sweep's own output. It is the bug inventory of plan §1 (B1–B4): fixing one removes its entries, and this file then
 * fails until `KNOWN` is updated — which is the proof a fix covers the whole window, not one schedule.
 */
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { baselineOf, checkInvariants, formatFailure, platform, runSchedule, type Outcome, type Schedule, type Step } from './harness.ts'

/** One crash window that breaks an invariant: the k-th write, the SQL it hit, and the invariant ids it breaks. */
interface Known {
  readonly k: number
  readonly write: string
  readonly ids: ReadonlyArray<string>
}

interface Scenario {
  readonly name: string
  readonly steps: ReadonlyArray<Step>
}

/** An event wake then two timer wakes: the wake path B3 lives in, on both kinds of park. */
const timerWakesSteps: ReadonlyArray<Step> = [
  { _tag: 'start' },
  { _tag: 'signal', data: 1 },
  { _tag: 'jump', millis: 3_600_000 },
  { _tag: 'jump', millis: 3_600_000 },
]

const scenarios: ReadonlyArray<Scenario> = [
  { name: 'cancel-parked', steps: [{ _tag: 'start' }, { _tag: 'cancel' }] },
  { name: 'timer-wakes', steps: timerWakesSteps },
  {
    name: 'run-timeout',
    steps: [
      { _tag: 'start', timeoutMillis: 1_800_000 },
      { _tag: 'jump', millis: 1_800_000 },
    ],
  },
  {
    name: 'duplicate-signals',
    steps: [{ _tag: 'start' }, { _tag: 'signal', data: 1 }, { _tag: 'signal', data: 2 }, { _tag: 'signal', data: 3 }],
  },
]

/**
 * The crash windows that still break an invariant, pasted from this file's own output: one entry per write of one
 * scenario, the comment naming the bug of plan §1 behind it. Every list is empty since B1–B4 were fixed
 * (`recovery.test.ts` keeps one regression per window); paste an entry back here if a change reopens one.
 *
 * Fixing or reopening a window means updating its list: this file then fails listing every entry that disappeared or
 * appeared, which is the proof a fix covers the whole window and not one lucky schedule.
 */
const KNOWN = {
  'cancel-parked': [],
  'timer-wakes': [],
  'run-timeout': [],
  'duplicate-signals': [],
} satisfies Record<string, ReadonlyArray<Known>>

const OUTCOME_SHAPE = (outcome: Outcome) => ({
  state: outcome.state,
  reason: outcome.reason,
  output: outcome.output,
  compensation: outcome.compensation,
  committed: outcome.committed,
  applied: outcome.applied,
  wakeSignals: outcome.wakeSignals,
  unconsumed: outcome.unconsumed,
  unsettledWaits: outcome.unsettledWaits,
  epoch: outcome.epoch,
  errors: outcome.errors,
  violations: outcome.violations,
})

/** The known windows of a scenario; a scenario with no entry has none, which the sweep then proves. */
const known = new Map<string, ReadonlyArray<Known>>(Object.entries(KNOWN))

const knownOf = (name: string): ReadonlyArray<Known> => known.get(name) ?? []

const sameIds = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => a.length === b.length && a.every((id, index) => id === b[index])

/** Names the scenario and the write position of every window that appeared or disappeared, so a failure is diagnosable. */
const windowMessage = (name: string, found: ReadonlyArray<Known>) => {
  const expected = knownOf(name)
  const unexpected = found.filter(entry => !expected.some(known => known.k === entry.k && known.write === entry.write && sameIds(known.ids, entry.ids)))
  const healed = expected.filter(known => !found.some(entry => known.k === entry.k && known.write === entry.write && sameIds(known.ids, entry.ids)))
  return `${name}: ${unexpected.length} crash windows broke an invariant but are not in KNOWN (${unexpected.map(entry => `write ${entry.k} @ ${entry.write || '?'}`).join(', ') || 'none'}); ${healed.length} known windows no longer break one (${healed.map(entry => `write ${entry.k} @ ${entry.write}`).join(', ') || 'none'})`
}

const swept = (steps: ReadonlyArray<Step>, outcome: Outcome, baseline: Outcome, violations: ReadonlyArray<string>) =>
  formatFailure({ schedule: { steps, crashes: [] }, outcome, violations }) +
  `\ncrash-free baseline: state ${baseline.state} compensation ${baseline.compensation} committed [${baseline.committed}] applied [${baseline.applied}]`

/** One crash point per write, from the first write up to the one that leaves lifetime 0 without a crash. */
const sweep = (steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const baseline = yield* baselineOf(steps)
    const found: Array<Known> = []
    let visited = 0
    for (let k = 1; k <= 400; k++) {
      const schedule: Schedule = { steps, crashes: [{ lifetime: 0, at: { write: k } }] }
      const outcome = yield* runSchedule(schedule)
      const violations = checkInvariants(outcome, baseline, outcome.ledger, outcome.committedAtStart)
      if (!outcome.crashed) {
        // Past lifetime 0's last write: nothing crashed, so this is the crash-free run and must break nothing.
        assert.deepStrictEqual(violations, [], swept(steps, outcome, baseline, violations))
        return { found, visited }
      }
      visited += 1
      if (violations.length > 0) found.push({ k, write: (outcome.crashedAt ?? '').slice(0, 40), ids: violations.map(violation => violation.slice(0, 2)) })
    }
    return { found, visited }
  })

describe('a crash before any journal write of a run', () => {
  for (const scenario of scenarios) {
    it.effect(
      `${scenario.name}: the end matches the crash-free run, except for the known windows`,
      () =>
        Effect.gen(function* () {
          const { found, visited } = yield* sweep(scenario.steps)
          assert.isAtLeast(visited, 15, `the sweep only reached ${visited} crash points; the transformer must have counted more`)
          assert.deepStrictEqual(found, knownOf(scenario.name), windowMessage(scenario.name, found))
        }).pipe(Effect.provide(platform)),
      180_000, // ~40 schedules, each 2–3 kernels; one B3 schedule spins the timer (I5) for ~a minute of simulated time
    )
  }

  it.effect(
    'a crash-free schedule is deterministic',
    () =>
      Effect.gen(function* () {
        const first = yield* runSchedule({ steps: timerWakesSteps, crashes: [] })
        const second = yield* runSchedule({ steps: timerWakesSteps, crashes: [] })
        assert.deepStrictEqual(first.writes, second.writes, 'the journal writes of two identical runs must match')
        assert.deepStrictEqual(OUTCOME_SHAPE(first), OUTCOME_SHAPE(second), 'the two runs must end the same')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
