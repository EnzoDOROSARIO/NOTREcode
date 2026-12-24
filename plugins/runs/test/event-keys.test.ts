import { assert, describe, it } from '@effect/vitest'
import { migrate, transaction } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { statementPlans } from '@notrecode/storage/testing'
import { Effect, Option } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import type { RunEventBody } from '../src/contracts.ts'
import { type Journal, makeJournal, migrations } from '../src/journal.ts'
import { RunLifecycle } from '../src/run-machine.ts'
import { platform, scratch } from './fixtures.ts'

type Progress = Extract<RunEventBody, { readonly _tag: 'Progress' }>

const report = (key: string, label: string | null = 'Bash'): Progress => ({ _tag: 'Progress', key, label, phase: 'started' })

const started = (idempotencyKey: string, repeatable = false): RunEventBody => ({
  _tag: 'Activity',
  name: 'tool',
  idempotencyKey,
  status: 'started',
  error: null,
  attempt: 1,
  ...(repeatable ? { repeatable: true } : {}),
})

const startsOf = (journal: Journal, idempotencyKey: string) =>
  Effect.map(journal.activityStarts({ runId: 'run-1', idempotencyKey, repeatable: false }), earlier => earlier.starts)

/** A journal in a scratch home. */
const withJournal = <A, E>(use: (journal: Journal, sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const { db } = yield* scratch
    return yield* Effect.gen(function* () {
      yield* migrate({ plugin: 'runs', migrations })
      return yield* use(yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void }), yield* SqlClient.SqlClient)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: db })))
  }).pipe(Effect.scoped, Effect.provide(platform))

/** A run being driven; answers its claim epoch. */
const driven = Effect.fn('test run driven')(function* (journal: Journal, sql: SqlClient.SqlClient, runId: string) {
  yield* journal.createRun({
    runId,
    kind: 'k',
    threadId: null,
    input: null,
    snapshot: RunLifecycle.initial(runId).persisted,
    pin: { identity: 'x', plugins: [] },
  })
  const { epoch } = Option.getOrThrow(yield* journal.claim({ runId, owner: 'a', leaseMillis: 1_000, respectLease: false }))
  yield* sql`UPDATE runs SET state = 'running' WHERE run_id = ${runId}`

  return epoch
})

/**
 * Each tool call of a turn asks the journal whether it was reported before, and each activity how often it was started.
 * Both read every event the run had written so far, so each call of a long turn cost more than the last (2026-12-24).
 */
describe('what a running turn asks its journal on every tool call', () => {
  it.effect('reads only the events since the last call, never all the events of the run', () =>
    withJournal((journal, sql) =>
      Effect.gen(function* () {
        const epoch = yield* driven(journal, sql, 'run-1')
        yield* journal.appendProgress('run-1', epoch, report('call-1'))
        yield* journal.appendProgress('run-1', epoch, report('call-2'))
        yield* startsOf(journal, 'k')
        // Reading this event again would fail: it is no JSON any more.
        yield* sql`UPDATE run_events SET body = 'unreadable' WHERE seq = (SELECT MIN(seq) FROM run_events)`
        yield* TestClock.adjust('1 minute')
        const plans = yield* statementPlans(sql, Effect.andThen(journal.appendProgress('run-1', epoch, report('call-3')), startsOf(journal, 'k')), statement =>
          statement.includes('run_events'),
        )
        assert.lengthOf(plans, 4, 'the new events twice, the report, and the last activity it moves')
        assert.deepStrictEqual(
          plans.flatMap(plan =>
            plan.steps.filter(
              step =>
                step.includes('run_events_run (run_id=?)') ||
                // A key never seen before leaves an empty list, `1=0`: its plan says SCAN, but no row is read.
                (/^SCAN run_events\b/u.test(step) && !plan.statement.includes('FROM run_events WHERE 1=0')),
            ),
          ),
          [],
          plans.flatMap(plan => [plan.statement, ...plan.steps]).join('\n'),
        )
      }),
    ),
  )

  it.effect('answers the same after a restart, and counts what another process wrote', () =>
    withJournal((journal, sql) =>
      Effect.gen(function* () {
        const epoch = yield* driven(journal, sql, 'run-1')
        const lastActivity = Effect.map(sql<{ at: number }>`SELECT last_activity_at AS at FROM runs WHERE run_id = 'run-1'`, rows => rows[0]?.at)
        const reports = Effect.map(journal.runEvents('run-1'), events => events.filter(event => event.body._tag === 'Progress').length)
        yield* journal.appendProgress('run-1', epoch, report('call-1'))
        yield* journal.appendEvent('run-1', started('k'))
        assert.strictEqual(yield* startsOf(journal, 'k'), 1)
        const first = yield* lastActivity
        yield* TestClock.adjust('1 minute')

        const restarted = yield* makeJournal({ onEvent: Effect.void, onSignal: Effect.void }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
        // A drive that starts again reports the same call; a changed label is news about it, not a new step.
        yield* restarted.appendProgress('run-1', epoch, report('call-1'))
        yield* restarted.appendProgress('run-1', epoch, report('call-1', 'Read'))
        assert.strictEqual(yield* reports, 2)
        assert.strictEqual(yield* lastActivity, first)
        yield* restarted.appendEvent('run-1', started('k'))
        yield* restarted.appendProgress('run-1', epoch, report('call-2'))
        assert.strictEqual(yield* lastActivity, (first ?? 0) + 60_000)

        // The first journal wrote neither of these.
        assert.strictEqual(yield* startsOf(journal, 'k'), 2)
        yield* journal.appendProgress('run-1', epoch, report('call-2'))
        assert.strictEqual(yield* reports, 3)
      }),
    ),
  )

  it.effect('knows from the new events alone whether an earlier start was cut off', () =>
    withJournal((journal, sql) =>
      Effect.gen(function* () {
        yield* driven(journal, sql, 'run-1')
        const asked = (repeatable: boolean) => journal.activityStarts({ runId: 'run-1', idempotencyKey: 'k', repeatable })
        const both = Effect.all([asked(true), asked(false)])
        assert.deepStrictEqual(yield* asked(false), { starts: 0, cutOff: false })
        yield* journal.appendEvent('run-1', started('k', true))
        assert.deepStrictEqual(
          yield* both,
          [
            { starts: 1, cutOff: false },
            { starts: 1, cutOff: true },
          ],
          'safe to run again only when both the start and the plugin now say so',
        )
        yield* journal.appendEvent('run-1', { _tag: 'Activity', name: 'tool', idempotencyKey: 'k', status: 'failed', error: 'no', attempt: 1 })
        assert.deepStrictEqual(yield* asked(false), { starts: 1, cutOff: false }, 'a recorded failure ends the start before it')
        yield* journal.appendEvent('run-1', started('k'))
        assert.deepStrictEqual(yield* both, [
          { starts: 2, cutOff: true },
          { starts: 2, cutOff: true },
        ])
      }),
    ),
  )

  it.effect('records one of two equal reports made side by side', () =>
    withJournal((journal, sql) =>
      Effect.gen(function* () {
        const epoch = yield* driven(journal, sql, 'run-1')
        const twice = journal.appendProgress('run-1', epoch, report('call-1'))
        yield* Effect.all([twice, twice], { concurrency: 'unbounded' })
        yield* journal.appendEvent('run-1', started('k'))
        const starts = startsOf(journal, 'k')
        assert.deepStrictEqual(yield* Effect.all([starts, starts], { concurrency: 'unbounded' }), [1, 1])
        assert.lengthOf(
          (yield* journal.runEvents('run-1')).filter(event => event.body._tag === 'Progress'),
          1,
        )
      }),
    ),
  )

  it.effect('forgets an event that was rolled back or deleted', () =>
    withJournal((journal, sql) =>
      Effect.gen(function* () {
        yield* driven(journal, sql, 'run-1')
        const starts = (idempotencyKey: string) => startsOf(journal, idempotencyKey)
        const undone = Effect.gen(function* () {
          yield* journal.appendEvent('run-1', started('undone'))
          assert.strictEqual(yield* starts('undone'), 1)
          return yield* Effect.fail('undo')
        })
        yield* Effect.exit(transaction(undone).pipe(Effect.provideService(SqlClient.SqlClient, sql)))
        // This event takes the number of the one rolled back.
        yield* journal.appendEvent('run-1', started('kept'))
        assert.deepStrictEqual([yield* starts('undone'), yield* starts('kept')], [0, 1])

        yield* journal.deleteRun('run-1')
        assert.strictEqual(yield* starts('kept'), 0)
      }),
    ),
  )
})
