import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { runKind, runsPlugin, runsPrune, runsStart } from '@maocode/runs'
import { Effect, Queue, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { healthPlugin, healthReport } from '../src/index.ts'

/** The inbox's `notifications.send` contract, as far as the health plugin uses it: it calls it by id. */
const notificationsSend = defineOperation({
  id: 'notifications.send',
  kind: 'mutation',
  description: 'Record a notification. Runs only when the user asked to notify.',
  input: Schema.Struct({
    participant: Schema.Struct({ id: Schema.String, kind: Schema.String, installation: Schema.NullOr(Schema.String) }),
    title: Schema.String,
    body: Schema.String,
    source: Schema.Struct({ kind: Schema.String, id: Schema.String }),
  }),
  output: Schema.Struct({}),
})

type Notification = typeof notificationsSend.input.Type
type Report = typeof healthReport.output.Type

/** Records notifications and every finished `health.report`, so the test waits on the checks, not on time. */
const witness = (sent: Queue.Queue<Notification>, reports: Queue.Queue<Report>) =>
  definePlugin({
    id: 'witness',
    version: '1.0.0',
    operations: [notificationsSend],
    setup: Effect.succeed([
      contribute(notificationsSend).impl({ name: 'record', run: input => Effect.as(Queue.offer(sent, input), {}) }),
      contribute(healthReport).observe({
        name: 'record',
        tap: event => (event._tag === 'Succeeded' && event.input.source === 'runs.storage' ? Effect.asVoid(Queue.offer(reports, event.output)) : Effect.void),
      }),
    ]),
  })

const noop = definePlugin({
  id: 'fixture-noop',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({ kind: 'fixture.noop', description: 'Completes at once.', input: Schema.Struct({}), output: Schema.Struct({}), run: () => Effect.succeed({}) }),
  ),
})

const prune = 'mao runs prune --older-than-days 30 --keep-latest 100 --yes'

describe('run storage health check', () => {
  it.effect('warns in the inbox once per window while the journal is past maxRuns, with the prune command; a prune recovers it', () =>
    Effect.gen(function* () {
      const sent = yield* Queue.unbounded<Notification>()
      const reports = yield* Queue.unbounded<Report>()
      const kernel = yield* makeKernel([
        runsPlugin({ storageWarning: { maxRuns: 2, checkEvery: '1 day', warnEvery: '7 days' }, timerPollInterval: '1 day' }),
        healthPlugin({ notifyAfter: 3 }),
        noop,
        witness(sent, reports),
      ])
      for (const runId of ['r1', 'r2', 'r3']) yield* kernel.invoke(runsStart, { kind: 'fixture.noop', input: {}, runId })

      // The first check runs a minute after boot and notifies at once, although notifyAfter is 3.
      yield* TestClock.adjust('1 minute')
      const first = yield* Queue.take(reports)
      assert.isTrue(first.notified)
      assert.include(first.entry, { source: 'runs.storage', state: 'failing', lastError: 'run storage holds 3 runs (limit 2); 3 settled runs can be pruned' })
      assert.include(first.entry.hint, prune)
      const notification = yield* Queue.take(sent)
      assert.strictEqual(notification.title, 'runs.storage: run storage is past its warning threshold')
      assert.include(notification.body, '3 runs (limit 2)')
      assert.include(notification.body, prune)

      // Daily checks inside the week stay in health.list without another notification.
      for (let check = 1; check <= 6; check++) {
        yield* TestClock.adjust('1 day')
        const report = yield* Queue.take(reports)
        assert.isFalse(report.notified, `check on day ${check}`)
        assert.strictEqual(report.entry.count, check + 1)
      }
      yield* TestClock.adjust('1 day')
      assert.isTrue((yield* Queue.take(reports)).notified, 'a week later it warns again')
      assert.strictEqual((yield* Queue.take(sent)).title, notification.title)

      yield* kernel.invoke(runsPrune, { runIds: ['r1', 'r2'], confirm: true })
      yield* TestClock.adjust('1 day')
      const recovered = yield* Queue.take(reports)
      assert.include(recovered.entry, { state: 'recovered' })
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )
})
