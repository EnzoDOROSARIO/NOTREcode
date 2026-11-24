import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, Kernel, makeKernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { healthDismiss, healthList, healthPlugin, healthReport, reportHealth } from '../src/index.ts'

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

const inboxFixture = (sent: Array<typeof notificationsSend.input.Type>) =>
  definePlugin({
    id: 'inbox-fixture',
    version: '1.0.0',
    operations: [notificationsSend],
    setup: Effect.succeed([contribute(notificationsSend).impl({ name: 'record', run: input => Effect.sync(() => (sent.push(input), {})) })]),
  })

const failure = { source: 'usage.record', problem: 'a model call was not recorded', hint: 'Check the database.' }

describe('health', () => {
  it.effect('folds repeated failures into one entry and tells the inbox once, at the threshold', () =>
    Effect.gen(function* () {
      const sent: Array<typeof notificationsSend.input.Type> = []
      const kernel = yield* makeKernel([healthPlugin({ notifyAfter: 3 }), inboxFixture(sent)])
      const first = yield* kernel.invoke(healthReport, { ...failure, error: 'disk I/O error' })
      yield* TestClock.adjust('1 second')
      yield* kernel.invoke(healthReport, { ...failure, error: 'disk I/O error' })
      yield* TestClock.adjust('1 second')
      const third = yield* kernel.invoke(healthReport, { ...failure, error: 'database is locked' })
      const fourth = yield* kernel.invoke(healthReport, failure)
      assert.deepStrictEqual([first.notified, third.notified, fourth.notified], [false, true, false])
      assert.include(fourth.entry, { count: 4, state: 'failing', firstAt: 0, lastAt: 2_000, notifiedAt: 2_000, lastError: null })
      assert.deepStrictEqual(
        sent.map(each => [each.participant.id, each.title, each.source.kind]),
        [['local', 'usage.record keeps failing (3×)', 'health']],
      )
      const { entries } = yield* kernel.invoke(healthList, {})
      assert.deepStrictEqual(
        entries.map(entry => [entry.key, entry.count, entry.hint]),
        [['usage.record|a model call was not recorded', 4, 'Check the database.']],
      )
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )

  it.effect('a recovery closes the streak: it leaves the default list, and the next failures count and notify again', () =>
    Effect.gen(function* () {
      const sent: Array<typeof notificationsSend.input.Type> = []
      const kernel = yield* makeKernel([healthPlugin({ notifyAfter: 2 }), inboxFixture(sent)])
      yield* kernel.invoke(healthReport, failure)
      yield* kernel.invoke(healthReport, failure)
      yield* kernel.invoke(healthReport, { ...failure, status: 'recovered' })
      assert.deepStrictEqual((yield* kernel.invoke(healthList, {})).entries, [])
      assert.deepStrictEqual(
        (yield* kernel.invoke(healthList, { includeRecovered: true })).entries.map(entry => entry.state),
        ['recovered'],
      )
      yield* kernel.invoke(healthReport, failure)
      const again = yield* kernel.invoke(healthReport, failure)
      assert.isTrue(again.notified)
      assert.strictEqual(again.entry.count, 2)
      assert.strictEqual(sent.length, 2)
      const key = again.entry.key
      assert.deepStrictEqual(yield* kernel.invoke(healthDismiss, { key }), { removed: true })
      assert.deepStrictEqual((yield* kernel.invoke(healthList, { includeRecovered: true })).entries, [])
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )

  it.effect('without the inbox, a repeated failure is still listed and not marked notified', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([healthPlugin({ notifyAfter: 1 })])
      const reported = yield* kernel.invoke(healthReport, failure)
      assert.isFalse(reported.notified)
      assert.isNull(reported.entry.notifiedAt)
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )

  it.effect('reportHealth turns a swallowed failure into an entry, and never fails without a kernel or the plugin', () =>
    Effect.gen(function* () {
      yield* reportHealth({ ...failure, error: 'no kernel here' })
      const bare = yield* makeKernel([])
      yield* reportHealth(failure).pipe(Effect.provideService(Kernel, bare))
      const kernel = yield* makeKernel([healthPlugin()])
      yield* reportHealth({ ...failure, error: 'x'.repeat(2_000) }).pipe(Effect.provideService(Kernel, kernel))
      const [entry] = (yield* kernel.invoke(healthList, { source: 'usage.record' })).entries
      assert.strictEqual(entry?.lastError?.length, 500)
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ':memory:' }))),
  )
})
