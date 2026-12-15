/**
 * The four crash windows of plan §1 (B1–B4), one regression each: a run crashes between two journal writes, the next
 * lifetime recovers like a booting runtime, and the end must equal the crash-free run (I1–I6, `harness.ts`).
 *
 * Each case fails before its fix and passes after:
 * - R1 (B1) a cancelled run whose saga was never decided is decided at recovery.
 * - R2 (B2) a parked run past its deadline is cancelled even though the crash hit the timeout's own writes.
 * - R3 (B3) a wait outcome and its `run_waits` row settle in one transaction (no stale open row, no timer spin).
 * - R4 (B4) a parked run with an unconsumed signal is driven at recovery without a redelivery.
 */
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { baselineOf, checkInvariants, formatFailure, platform, runSchedule, type Outcome, type Schedule, type Step } from './harness.ts'

/** A cancelled parked run: `A` commits, the run parks on its event, and the cancel arrives in the next lifetime. */
const cancelSteps: ReadonlyArray<Step> = [{ _tag: 'start' }, { _tag: 'restart' }, { _tag: 'cancel' }]

/** A parked run with a 30-minute timeout: the timer fires in the second lifetime, after the restart. */
const timeoutSteps: ReadonlyArray<Step> = [{ _tag: 'start', timeoutMillis: 1_800_000 }, { _tag: 'restart' }, { _tag: 'jump', millis: 1_800_000 }]

/** An event wake, then the two timers: the wake path B3 lives in and the second park the stale wait makes spin. */
const wakeSteps: ReadonlyArray<Step> = [
  { _tag: 'start' },
  { _tag: 'signal', data: 1 },
  { _tag: 'restart' },
  { _tag: 'jump', millis: 3_600_000 },
  { _tag: 'jump', millis: 3_600_000 },
]

/**
 * Three real SQLite kernels on a scratch file, plus the harness's settle and simulated clock: measured 1.5–5 s per case
 * on a machine at load 40, so the 2 s default is too tight and this is not a sleep in the test.
 */
const KERNELS = 15_000

const drive = (schedule: Schedule) =>
  Effect.gen(function* () {
    const baseline = yield* baselineOf(schedule.steps)
    const outcome = yield* runSchedule(schedule)

    return { baseline, outcome, violations: checkInvariants(outcome, baseline, outcome.ledger, outcome.committedAtStart) }
  })

/** Every case asserts the same two things first: no invariant broke, and the crash-free end is the expected end. */
const assertRecovered = (schedule: Schedule, outcome: Outcome, baseline: Outcome, violations: ReadonlyArray<string>) => {
  assert.deepStrictEqual(violations, [], formatFailure({ schedule, outcome, violations }))
  assert.strictEqual(outcome.state, 'cancelled', formatFailure({ schedule, outcome, violations }))
  assert.match(outcome.reason ?? '', /^timed out: /, formatFailure({ schedule, outcome, violations }))
  assert.strictEqual(outcome.compensation, 'done', formatFailure({ schedule, outcome, violations }))
  assert.deepStrictEqual(outcome.committed, baseline.committed, formatFailure({ schedule, outcome, violations }))
}

describe('recovery closes the crash windows of the runs journal', () => {
  it.effect(
    'R1 (B1): a cancelled run whose saga was never decided is decided at recovery',
    () =>
      Effect.gen(function* () {
        const schedule: Schedule = { steps: cancelSteps, crashes: [{ lifetime: 1, at: { match: /^\s*UPDATE runs SET compensation/ } }] }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assert.deepStrictEqual(violations, [], formatFailure({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'cancelled', formatFailure({ schedule, outcome, violations }))
        assert.strictEqual(outcome.compensation, 'done', formatFailure({ schedule, outcome, violations }))
        assert.include(outcome.applied, 'undo:r/A/compensate', formatFailure({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.applied, baseline.applied, formatFailure({ schedule, outcome, violations }))
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'R2a (B2): a timeout whose cancel signal was never recorded still cancels the run',
    () =>
      Effect.gen(function* () {
        const schedule: Schedule = { steps: timeoutSteps, crashes: [{ lifetime: 1, at: { match: /INTO run_signals/ } }] }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assertRecovered(schedule, outcome, baseline, violations)
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'R2b (B2): a timeout whose deadline was never cleared still cancels the run',
    () =>
      Effect.gen(function* () {
        const schedule: Schedule = { steps: timeoutSteps, crashes: [{ lifetime: 1, at: { match: /^\s*UPDATE runs SET deadline_at = NULL/ } }] }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assertRecovered(schedule, outcome, baseline, violations)
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'R3 (B3): a wake settles its wait in the same transaction, so the next park has no stale row',
    () =>
      Effect.gen(function* () {
        const schedule: Schedule = { steps: wakeSteps, crashes: [{ lifetime: 1, at: { match: /^\s*UPDATE run_waits SET settled_at/ } }] }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assert.deepStrictEqual(violations, [], formatFailure({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'completed', formatFailure({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.unsettledWaits, [], formatFailure({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.committed, baseline.committed, formatFailure({ schedule, outcome, violations }))
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'R4 (B4): a parked run with an unconsumed signal is driven at recovery, without a redelivery',
    () =>
      Effect.gen(function* () {
        // The cancel signal lands, then the claim that would apply it crashes: `retryCrashedStep: false` is the point,
        // the step is not re-issued, so only recovery can apply the signal. The trailing `restart` ends the schedule
        // right after that recovery: no `finalize`, so the run's own 1-day event timeout cannot heal it — only the
        // recovery pass can.
        const steps: ReadonlyArray<Step> = [...cancelSteps, { _tag: 'restart' }]
        const schedule: Schedule = {
          steps,
          crashes: [{ lifetime: 1, at: { match: /^\s*UPDATE runs SET epoch/ } }],
          retryCrashedStep: false,
        }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assert.deepStrictEqual(violations, [], formatFailure({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'cancelled', formatFailure({ schedule, outcome, violations }))
        assert.strictEqual(outcome.compensation, 'done', formatFailure({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.committed, baseline.committed, formatFailure({ schedule, outcome, violations }))
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )
})
