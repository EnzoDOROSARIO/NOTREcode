/**
 * Seeded crash schedules: Effect 4.1's `Arbitrary` (no fast-check in the tree) generates crashes, duplicate signals,
 * clock jumps, a cancel and a lease steal; each schedule must end exactly like the crash-free run of the same steps
 * (I1–I6, see `harness.ts`). A falsification shrinks to a minimal schedule and prints the seed, the shrunk schedule and
 * Effect's own `Replay:` token.
 *
 * A normal suite runs the small fixed-seed run below; the `runs/fault-sweep` periodic check runs the high-seed one
 * (`FAULTS_RUNS`), which is why this file reads two variables:
 *
 * - `FAULTS_SEED` (default `notrecode-faults-1`): the generator's seed. A failure prints it and a `Replay:` token that
 *   reproduces the same schedule and shrink path: pass it as `Arbitrary.checkEffect(…, { replay })`.
 * - `FAULTS_RUNS` (default 8): how many schedules. Schedules are ~0.3 s each, so the periodic check sizes this to fit
 *   its ~5 min cap; `FAULTS_RUNS=300` is the plan's high-seed run on an idle machine.
 */
import { assert, describe, it } from '@effect/vitest'
import { Arbitrary, Config, Effect, Schema } from 'effect'
import { baselineOf, checkInvariants, formatFailure, platform, runSchedule, type Outcome, type Schedule, type Step } from './harness.ts'

/** The fixed seed the normal suite always runs: the same schedules every time, so a failure is a schedule, not a mood. */
const SEED = 'notrecode-faults-1'
/** Enough schedules to exercise every branch the generator can reach, in about two seconds. */
const SMALL_RUNS = 8

/** A write index of a crash-free run of these steps: the sweep of `crash-sweep.system.test.ts` stays under 90 writes. */
const Crash = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 90 }))

/**
 * One generated run: a crash before that write of lifetime 0 and, if a second is drawn, of lifetime 1 — a crash ends its
 * lifetime, so the second one lands in the process a restart recovered.
 */
const Plan = Schema.Struct({
  crashes: Schema.Array(Crash).check(Schema.isMaxLength(2)),
  /** Up to three redeliveries of the same named event: I3 says it lands once. */
  duplicates: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
  /** A lease-length jump, an hour, a day: the timers of the scenario are 1 h and the event timeout 1 day. */
  jumps: Schema.Array(Schema.Literals([1_000, 3_600_000, 86_400_000])).check(Schema.isMaxLength(3)),
  /** Where the cancel lands among the steps before the first jump (`null`: never). */
  cancelAt: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 }))),
  /** Hold B and resume the run from a second kernel first: the first driver's commit is fenced (`StaleEpoch`). */
  stealAtB: Schema.Boolean,
})
type Plan = typeof Plan.Type

const schedules = Arbitrary.schema(Plan)
/**
 * The generated run as the harness drives it: signals, the cancel among them, then the jumps, with one crash per lifetime
 * drawn.
 *
 * The cancel is clamped to the steps before the first jump on purpose. A crash kills the process whose timer fiber sleeps
 * exactly until the run's next deadline, and the surviving process only notices a parked run's timer at its next poll —
 * `timerPollInterval: 1 day` in the harness, the choice that keeps a sweep fast. A cancel drawn after a jump would
 * therefore compare two different moments of the same run (settled before the fault, still parked after it): a timing
 * artifact of the harness, not a journal window. Before any jump the run is parked on its event or its first timer in
 * both cases, so the end is deterministic. `crash-sweep.system.test.ts` sweeps the cancel-after-a-restart window and
 * `injection.test.ts` pins the steal and its fence.
 */
const toSchedule = (plan: Plan): Schedule => {
  const steps: Array<Step> = [{ _tag: 'start' }, ...Array.from({ length: plan.duplicates }, (_, index): Step => ({ _tag: 'signal', data: index + 1 }))]
  // `null` draws no cancel at all: the run ends on its own timers, which `finalize` lets it do.
  if (plan.cancelAt !== null) steps.splice(Math.min(plan.cancelAt, steps.length), 0, { _tag: 'cancel' })
  steps.push(...plan.jumps.map((millis): Step => ({ _tag: 'jump', millis })))
  return { steps, crashes: plan.crashes.map((write, lifetime) => ({ lifetime, at: { write } })), stealAtB: plan.stealAtB }
}

interface Driven {
  readonly schedule: Schedule
  readonly outcome: Outcome
  readonly violations: ReadonlyArray<string>
}

/** Drives one schedule and compares it with the crash-free run of its own steps: the property's whole body. */
const drive = (plan: Plan) =>
  Effect.gen(function* () {
    const schedule = toSchedule(plan)
    const baseline = yield* baselineOf(schedule.steps)
    const outcome = yield* runSchedule(schedule)

    return {
      schedule,
      outcome,
      violations: checkInvariants(outcome, baseline, outcome.ledger, outcome.committedAtStart),
    } satisfies Driven
  })

describe('a seeded crash schedule ends like its crash-free run', () => {
  it.effect(
    'every generated schedule keeps I1–I6',
    () =>
      Effect.gen(function* () {
        const seed = yield* Config.String('FAULTS_SEED').pipe(Config.withDefault(SEED))
        const runs = yield* Config.Int('FAULTS_RUNS').pipe(Config.withDefault(SMALL_RUNS))
        const result = yield* Arbitrary.checkEffect(schedules, plan => Effect.map(drive(plan), found => found.violations.length === 0), {
          runs,
          seed,
          maxShrinks: 200,
        })
        if (result._tag === 'Passed') return
        const formatted = Arbitrary.formatCheckFailure(result)
        if (result._tag !== 'Falsified') assert.fail(`seed=${seed} runs=${runs}\n${formatted}`)
        // The shrunk input is a schedule: driving it again (deterministically) is what names the violations and the
        // writes before each crash, which `formatCheckFailure` alone cannot see.
        const shrunk = yield* drive(result.shrunkInput)
        assert.fail(
          `seed=${seed} runs=${runs}: falsified after ${result.runs} run(s) and ${result.shrinks} shrink(s)\n` +
            formatFailure({ seed, schedule: shrunk.schedule, outcome: shrunk.outcome, violations: shrunk.violations }) +
            `\n${formatted}`,
        )
      }).pipe(Effect.provide(platform)),
    300_000, // 8 schedules × ~0.3 s in a normal suite; `FAULTS_RUNS` may ask for hundreds of them (the periodic check)
  )
})
