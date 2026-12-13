/**
 * Fault injection outside a crash: SQLite busy errors on journal writes, an activity that fails N times, and a lease
 * steal in the middle of an activity. Nothing here is a mock: the kernel, the runs engine, the journal and SQLite are
 * the real ones. The busy error comes from the test's own `Statement` transformer (`sql-faults.ts`, "no such function"
 * is what SQLite reports), the activity failures from the harness's ledger (a typed, retryable `StepFailed`), and the
 * steal from a second kernel on the same database whose claim supersedes the first driver's epoch.
 *
 * Each case proves the *injection*, not only the end state: the number of busy refusals, the activity's real attempts
 * (`runs.timeline`, as a user reads them) and the one fenced write the steal causes.
 */
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { baselineOf, checkInvariants, formatFailure, platform, runSchedule, type Outcome, type Schedule, type Step } from './harness.ts'

/** Real SQLite kernels on a scratch file plus the harness's settle: measured 1–3 s per case, so the 2 s default is tight. */
const KERNELS = 15_000

const drive = (schedule: Schedule) =>
  Effect.gen(function* () {
    const baseline = yield* baselineOf(schedule.steps)
    const outcome = yield* runSchedule(schedule)

    return { baseline, outcome, violations: checkInvariants(outcome, baseline, outcome.ledger, outcome.committedAtStart) }
  })

const journalErrors = (outcome: Outcome) => outcome.errors.filter(error => error.startsWith('JournalError'))

/** One activity as `runs.timeline` shows it: how many attempts it took, and how the last one ended. */
const activityOf = (outcome: Outcome, name: string) => outcome.timeline.find(entry => entry.kind === 'activity' && entry.name === name)

/** How many times the ledger applied a `do` side effect: a reconciled re-run is not a second application. */
const appliedCount = (outcome: Outcome, key: string) => outcome.applied.filter(entry => entry === `do:${key}`).length

/** The journal errors and the timeline entry, in the message of every assertion that could break. */
const context = ({ schedule, outcome, violations }: { readonly schedule: Schedule; readonly outcome: Outcome; readonly violations: ReadonlyArray<string> }) =>
  formatFailure({ schedule, outcome, violations })

describe('fault injection: busy journal writes, failing activities, a stolen lease', () => {
  it.effect(
    'a busy refusal on the commit of a finished activity is retried by the next lifetime, reconciled once',
    () =>
      Effect.gen(function* () {
        // A's side effect really ran, its journal commit hit SQLite busy, and the process restarted: the run is still
        // `running`, so only recovery (a lapsed lease, then `runs.recover`) drives it again. The trailing `restart` ends
        // the schedule before `finalize`, so the end state is the moment recovery resumed it: parked on the event.
        const steps: ReadonlyArray<Step> = [{ _tag: 'start' }, { _tag: 'restart' }, { _tag: 'restart' }]
        const schedule: Schedule = { steps, crashes: [], busy: { lifetime: 0, match: /INTO run_activities/, times: 1 } }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assert.deepStrictEqual(violations, [], context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.errors.length, 1, context({ schedule, outcome, violations }))
        assert.match(outcome.errors[0] ?? '', /^JournalError/, context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'waiting', context({ schedule, outcome, violations }))
        assert.include(outcome.committed, 'A', context({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.committed, baseline.committed, context({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.applied, baseline.applied, context({ schedule, outcome, violations }))
        // A's side effect ran in lifetime 0 and reconciled in lifetime 1: it was never committed when it re-ran (I1).
        assert.deepStrictEqual(
          outcome.ledger.entries.filter(entry => entry.key === 'r/A').map(entry => `${entry.lifetime}:${entry.outcome}`),
          ['0:applied', '1:reconciled'],
          context({ schedule, outcome, violations }),
        )
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'three busy refusals on a cancel: the fourth call cancels the run and decides its saga',
    () =>
      Effect.gen(function* () {
        const steps: ReadonlyArray<Step> = [
          { _tag: 'start' },
          { _tag: 'restart' },
          { _tag: 'cancel' },
          { _tag: 'cancel' },
          { _tag: 'cancel' },
          { _tag: 'cancel' },
        ]
        const schedule: Schedule = { steps, crashes: [], busy: { lifetime: 1, match: /^\s*UPDATE runs SET snapshot/, times: 3 } }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assert.deepStrictEqual(violations, [], context({ schedule, outcome, violations }))
        assert.strictEqual(journalErrors(outcome).length, 3, context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'cancelled', context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.compensation, 'done', context({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.committed, baseline.committed, context({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.applied, baseline.applied, context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.unconsumed, 0, context({ schedule, outcome, violations }))
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'an activity that fails twice is committed on its third attempt, without applying its effect twice',
    () =>
      Effect.gen(function* () {
        const steps: ReadonlyArray<Step> = [{ _tag: 'start' }, { _tag: 'signal', data: 1 }]
        const schedule: Schedule = { steps, crashes: [], failB: 2 }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assert.deepStrictEqual(violations, [], context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'completed', context({ schedule, outcome, violations }))
        const b = activityOf(outcome, 'B')
        assert.isDefined(b, context({ schedule, outcome, violations }))
        assert.strictEqual(b.status, 'committed', context({ schedule, outcome, violations }))
        // The kind's `retry: Schedule.recurs(2)` allows three attempts: two failed, the third committed.
        assert.strictEqual(b.attempts, 3, context({ schedule, outcome, violations }))
        assert.strictEqual(appliedCount(outcome, 'r/B'), 1, context({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.applied, baseline.applied, context({ schedule, outcome, violations }))
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'an activity that exhausts its retries fails the run, and runs.retry completes it',
    () =>
      Effect.gen(function* () {
        const steps: ReadonlyArray<Step> = [{ _tag: 'start' }, { _tag: 'signal', data: 1 }, { _tag: 'retry' }]
        const schedule: Schedule = { steps, crashes: [], failB: 3 }
        const { baseline, outcome, violations } = yield* drive(schedule)
        // The end is the baseline's: the retry step drove the failed run to completion. I2 holds after the retry.
        assert.deepStrictEqual(violations, [], context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'completed', context({ schedule, outcome, violations }))
        // The run really failed first (`runs.timeline` keeps the state it went through), then `runs.retry` re-drove it.
        assert.isTrue(
          outcome.timeline.some(entry => entry.kind === 'state' && entry.status === 'failed'),
          context({ schedule, outcome, violations }),
        )
        const b = activityOf(outcome, 'B')
        assert.isDefined(b, context({ schedule, outcome, violations }))
        assert.strictEqual(b.status, 'committed', context({ schedule, outcome, violations }))
        // Three failed attempts, then the retry's fourth one: never applied before it committed.
        assert.strictEqual(b.attempts, 4, context({ schedule, outcome, violations }))
        assert.strictEqual(appliedCount(outcome, 'r/B'), 1, context({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.applied, baseline.applied, context({ schedule, outcome, violations }))
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )

  it.effect(
    'a lease stolen in the middle of an activity fences the first driver, and the second finishes the run once',
    () =>
      Effect.gen(function* () {
        const steps: ReadonlyArray<Step> = [{ _tag: 'start' }, { _tag: 'signal', data: 1 }]
        const schedule: Schedule = { steps, crashes: [], stealAtB: true }
        const { baseline, outcome, violations } = yield* drive(schedule)
        assert.deepStrictEqual(violations, [], context({ schedule, outcome, violations }))
        // The held driver's commit is fenced by the epoch the second kernel claim bumped: one `StaleEpoch`, no retry loop.
        const stale = outcome.errors.filter(error => error.startsWith('StaleEpoch'))
        assert.strictEqual(stale.length, 1, context({ schedule, outcome, violations }))
        assert.strictEqual(outcome.state, 'completed', context({ schedule, outcome, violations }))
        assert.deepStrictEqual(outcome.applied, baseline.applied, context({ schedule, outcome, violations }))
        assert.strictEqual(appliedCount(outcome, 'r/B'), 1, context({ schedule, outcome, violations }))
        // B ran twice (the held one lost the lease, the second kernel's committed) and its effect applied once.
        assert.strictEqual(activityOf(outcome, 'B')?.attempts, 2, context({ schedule, outcome, violations }))
      }).pipe(Effect.provide(platform)),
    KERNELS,
  )
})
