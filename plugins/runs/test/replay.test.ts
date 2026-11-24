import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@maocode/kernel'
import { Effect, Ref, Schema } from 'effect'
import { activity, awaitApproval, runKind, runsDiffRecords, runsRecord, runsReplay, runsStart, StepRecords } from '../src/index.ts'
import { platform, restart, scratch } from './fixtures.ts'

const Step = Schema.Struct({ n: Schema.Number })

/**
 * Run kind `fixture.path`: `first` (which records `{ label }`), then `second` or `other` by `variant`, then an
 * approval when `ask`. `effects` counts every effect that really ran, so a replay can prove it ran none.
 */
const pathPlugin = (options: {
  readonly effects: Ref.Ref<number>
  readonly variant?: 'second' | 'other'
  readonly label?: string
  readonly version?: string
}) =>
  definePlugin({
    id: 'fixture-path',
    version: options.version ?? '1.0.0',
    setup: Effect.succeed(
      runKind({
        kind: 'fixture.path',
        description: 'Two steps whose second one depends on the plugin variant.',
        input: Schema.Struct({ ask: Schema.Boolean }),
        output: Schema.Struct({ total: Schema.Number }),
        run: input =>
          Effect.gen(function* () {
            const label = options.label ?? 'one'
            const first = yield* activity(
              'first',
              Effect.gen(function* () {
                yield* Ref.update(options.effects, count => count + 1)
                yield* StepRecords.record('first', { label, model: 'scripted/default' })
                return { n: 1 }
              }),
              { output: Step, replayCheck: () => Effect.succeed({ label }) },
            )
            const second = yield* activity(
              options.variant ?? 'second',
              Effect.as(
                Ref.update(options.effects, count => count + 1),
                { n: 2 },
              ),
              { output: Step },
            )
            if (input.ask) yield* awaitApproval('ship?')
            return { total: first.n + second.n }
          }),
      }),
    ),
  })

describe('runs.replay and run records', () => {
  it.live('a replay answers every step from the journal: the same path, zero effects, the same end', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const effects = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [pathPlugin({ effects })],
        use: session =>
          Effect.map(session.kernel.invoke(runsStart, { kind: 'fixture.path', input: { ask: false }, runId: 'path-1' }), run =>
            assert.strictEqual(run.state, 'completed'),
          ),
      })
      assert.strictEqual(yield* Ref.get(effects), 2)
      const report = yield* restart({ db, plugins: [pathPlugin({ effects })], use: session => session.kernel.invoke(runsReplay, { runId: 'path-1' }) })
      assert.strictEqual(yield* Ref.get(effects), 2, 'the replay ran no effect')
      assert.deepInclude(report, { outcome: 'identical', replayed: ['first', 'second'], journaled: 2, planDrift: null, divergence: null })
      assert.include(report.message, 'without repeating an effect')

      const stopped = yield* restart({
        db,
        plugins: [pathPlugin({ effects })],
        use: session => session.kernel.invoke(runsReplay, { runId: 'path-1', until: 1 }),
      })
      assert.deepInclude(stopped, { outcome: 'stopped', replayed: ['first'] })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a body that takes another path diverges at the first different step, with the plan drift that explains it', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const effects = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [pathPlugin({ effects })],
        use: session => session.kernel.invoke(runsStart, { kind: 'fixture.path', input: { ask: false }, runId: 'path-2' }),
      })
      const report = yield* restart({
        db,
        plugins: [pathPlugin({ effects, variant: 'other', version: '2.0.0' })],
        use: session => session.kernel.invoke(runsReplay, { runId: 'path-2' }),
      })
      assert.strictEqual(report.outcome, 'diverged')
      assert.deepInclude(report.divergence, { kind: 'activity', position: 1, activity: 'other', expected: 'second' })
      assert.include(report.message, 'took a different path')
      assert.isNotNull(report.planDrift)
      assert.isTrue(
        report.planDrift?.changed.some(change => change.startsWith('plugin fixture-path changed: 1.0.0#')),
        `the drift names the changed plugin: ${JSON.stringify(report.planDrift)}`,
      )
      assert.strictEqual(yield* Ref.get(effects), 2, 'the diverging replay ran nothing either')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a step whose recorded inputs differ now is reported with the field that changed', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const effects = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [pathPlugin({ effects })],
        use: session => session.kernel.invoke(runsStart, { kind: 'fixture.path', input: { ask: false }, runId: 'path-3' }),
      })
      const report = yield* restart({
        db,
        plugins: [pathPlugin({ effects, label: 'two' })],
        use: session => session.kernel.invoke(runsReplay, { runId: 'path-3' }),
      })
      assert.deepInclude(report.divergence, { kind: 'inputs', activity: 'first' })
      assert.deepStrictEqual(
        report.divergence?.fields.map(field => [field.path, field.a, field.b]),
        [['first.label', 'one', 'two']],
      )
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('a parked run replays up to its live edge', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const effects = yield* Ref.make(0)
      const report = yield* restart({
        db,
        plugins: [pathPlugin({ effects })],
        use: session =>
          Effect.andThen(
            session.kernel.invoke(runsStart, { kind: 'fixture.path', input: { ask: true }, runId: 'path-4' }),
            session.kernel.invoke(runsReplay, { runId: 'path-4' }),
          ),
      })
      assert.deepInclude(report, { state: 'waitingApproval', outcome: 'live-edge', replayed: ['first', 'second'], divergence: null })
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('runs.record keeps the plugin set and the step inputs; runs.diffRecords names the plugin whose hash changed', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const effects = yield* Ref.make(0)
      yield* restart({
        db,
        plugins: [pathPlugin({ effects })],
        use: session => session.kernel.invoke(runsStart, { kind: 'fixture.path', input: { ask: false }, runId: 'rec-a' }),
      })
      const { record, diff, same } = yield* restart({
        db,
        plugins: [pathPlugin({ effects, version: '1.1.0', label: 'two' })],
        use: session =>
          Effect.gen(function* () {
            yield* session.kernel.invoke(runsStart, { kind: 'fixture.path', input: { ask: false }, runId: 'rec-b' })
            return {
              record: yield* session.kernel.invoke(runsRecord, { runId: 'rec-a' }),
              diff: yield* session.kernel.invoke(runsDiffRecords, { a: 'rec-a', b: 'rec-b' }),
              same: yield* session.kernel.invoke(runsDiffRecords, { a: 'rec-a', b: 'rec-a' }),
            }
          }),
      })
      assert.isTrue(record.recorded)
      const path = record.plugins.find(plugin => plugin.id === 'fixture-path')
      assert.strictEqual(path?.version, '1.0.0')
      assert.match(path?.hash ?? '', /^[0-9a-f]{16}$/)
      assert.deepStrictEqual(
        record.entries.map(entry => [entry.name, entry.data]),
        [['first', { label: 'one', model: 'scripted/default' }]],
      )
      assert.isFalse(diff.identical)
      const plugin = diff.differences.find(entry => entry.path === 'plugins.fixture-path')
      assert.include(plugin?.explanation ?? '', `plugin fixture-path changed: 1.0.0#${path?.hash ?? ''} → 1.1.0#`)
      assert.deepInclude(diff.differences, { path: 'first.label', a: 'one', b: 'two', explanation: 'first.label: one → two' })
      assert.isTrue(same.identical)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.live('records off stores nothing; the replay still works from the journal', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      const effects = yield* Ref.make(0)
      const { record, report } = yield* restart({
        db,
        runs: { records: false },
        plugins: [pathPlugin({ effects })],
        use: session =>
          Effect.gen(function* () {
            yield* session.kernel.invoke(runsStart, { kind: 'fixture.path', input: { ask: false }, runId: 'off-1' })
            return {
              record: yield* session.kernel.invoke(runsRecord, { runId: 'off-1' }),
              report: yield* session.kernel.invoke(runsReplay, { runId: 'off-1' }),
            }
          }),
      })
      assert.deepInclude(record, { recorded: false, plugins: [], entries: [] })
      assert.strictEqual(report.outcome, 'identical')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
