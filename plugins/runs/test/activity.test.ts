import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { activityPlugin } from '@maocode/activity'
import { activityList } from '@maocode/activity/contracts'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Duration, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { awaitTimer, runKind, runsCancel, runsPlugin, runsStart } from '../src/index.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = Layer.unwrap(
  Effect.map(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-activity-runs-' }), 'runs.sqlite')
    }).pipe(Effect.provide(NodeServices.layer)),
    filename => node({ filename }),
  ),
)

const OkOutput = Schema.Struct({ done: Schema.Boolean })

/**
 * One run kind per state the activity mapping reads: a completed run (info), a run whose body died (error) and a run
 * parked on a timer that is then cancelled (warn).
 */
const fixturePlugin = definePlugin({
  id: 'activity-runs-fixture',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: 'fixture.turn',
      description: 'Completes at once, standing in for an agent turn.',
      input: Schema.Struct({}),
      output: OkOutput,
      run: () => Effect.succeed({ done: true }),
    }),
    ...runKind({
      kind: 'fixture.boom',
      description: 'Dies, so the run fails with its reason.',
      input: Schema.Struct({}),
      output: OkOutput,
      run: () => Effect.die('disk full'),
    }),
    ...runKind({
      kind: 'fixture.wait',
      description: 'Parks on a timer until cancelled.',
      input: Schema.Struct({}),
      output: Schema.Struct({ firedAt: Schema.Number }),
      run: () => awaitTimer({ duration: '1 hour' }),
    }),
  ]),
})

/** The runs plugin, its fixture kinds and the timeline narrowed to the one kind this chunk owns. */
const plugins = (options: { readonly timerPollInterval?: Duration.Input } = {}) => [
  runsPlugin({ timerPollInterval: options.timerPollInterval ?? '1 day' }),
  fixturePlugin,
  activityPlugin({ kinds: ['run'] }),
]

const byId = <A extends { readonly id: string }>(entries: ReadonlyArray<A>, id: string) => entries.find(entry => entry.id === id)

describe('activity.list over runs', () => {
  it.effect(
    'one entry per run: the level its state earns, `<kind> <state>` as the title and `mao runs inspect` as the way in',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel(plugins())
        yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: {}, runId: 'turn-1' })
        yield* TestClock.adjust('1 second')
        yield* kernel.invoke(runsStart, { kind: 'fixture.boom', input: {}, runId: 'boom-1' })
        yield* TestClock.adjust('1 second')
        // A run that parks on its timer is waiting; cancelling it is the third state the level maps.
        assert.strictEqual((yield* kernel.invoke(runsStart, { kind: 'fixture.wait', input: {}, runId: 'wait-1' })).state, 'waiting')
        yield* TestClock.adjust('1 second')
        assert.strictEqual((yield* kernel.invoke(runsCancel, { runId: 'wait-1', reason: 'changed my mind' })).run.state, 'cancelled')

        const listed = yield* kernel.invoke(activityList, {})
        assert.deepStrictEqual(listed.kinds, [{ kind: 'run', state: 'ok', count: 3, message: null }])

        const completed = byId(listed.entries, 'run:turn-1')
        assert.deepInclude(completed, {
          kind: 'run',
          level: 'info',
          title: 'fixture turn completed',
          inspect: 'mao runs inspect turn-1',
          thread: null,
          project: null,
        })
        const failed = byId(listed.entries, 'run:boom-1')
        assert.deepInclude(failed, { level: 'error', title: 'fixture boom failed', detail: 'defect: disk full', inspect: 'mao runs inspect boom-1' })
        const cancelled = byId(listed.entries, 'run:wait-1')
        assert.deepInclude(cancelled, { level: 'warn', title: 'fixture wait cancelled', detail: 'changed my mind' })

        // The timeline is newest first: each run moved a second after the one before it.
        assert.deepStrictEqual(
          listed.entries.map(entry => [entry.id, entry.at]),
          [
            ['run:wait-1', 3_000],
            ['run:boom-1', 1_000],
            ['run:turn-1', 0],
          ],
        )
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    // It boots a SQLite journal and starts three runs.
    15_000,
  )

  it.effect(
    'since drops a run settled before the window, without any owner filter reaching the store',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel(plugins())
        yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: {}, runId: 'old-1' })
        yield* TestClock.adjust('2 hours')
        yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: {}, runId: 'new-1' })

        const recent = yield* kernel.invoke(activityList, { since: '1h' })
        assert.deepStrictEqual(
          recent.entries.map(entry => entry.id),
          ['run:new-1'],
        )
        // Only a decoded caller crosses the boundary; an in-process scan reads every run the store still keeps.
        assert.deepStrictEqual(
          (yield* kernel.invoke(activityList, {})).entries.map(entry => entry.id),
          ['run:new-1', 'run:old-1'],
        )
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )
})
